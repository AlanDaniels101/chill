/* eslint-disable require-jsdoc */
import {initializeApp} from "firebase-admin/app";
import {getDatabase} from "firebase-admin/database";
import {execFileSync} from "node:child_process";

const PUSH_ALPHABET =
  "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";

type UnknownRecord = Record<string, unknown>;

function objectValue(value: unknown): UnknownRecord {
  return value && typeof value === "object" ? value as UnknownRecord : {};
}

export function timestampFromPushId(pushId: string): number | undefined {
  if (pushId.length < 8) {
    return undefined;
  }
  let timestamp = 0;
  for (const character of pushId.slice(0, 8)) {
    const value = PUSH_ALPHABET.indexOf(character);
    if (value < 0) {
      return undefined;
    }
    timestamp = timestamp * 64 + value;
  }
  return Number.isSafeInteger(timestamp) ? timestamp : undefined;
}

function trueKeyCount(value: unknown): number {
  return Object.values(objectValue(value)).filter((item) => item === true).length;
}

function argumentValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function readWithFirebaseCli(instance: string, path: string): unknown {
  const output = execFileSync(
    "firebase",
    ["database:get", path, "--instance", instance],
    {encoding: "utf8", maxBuffer: 20 * 1024 * 1024}
  );
  return JSON.parse(output);
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const instance = argumentValue("--instance");
  const baselineAt = Date.now();
  let groups: UnknownRecord;
  let hangouts: UnknownRecord;
  let existingGroups: UnknownRecord;
  let existingHangouts: UnknownRecord;
  let writeUpdates: (updates: Record<string, unknown>) => Promise<void>;

  if (instance) {
    groups = objectValue(readWithFirebaseCli(instance, "/groups"));
    hangouts = objectValue(readWithFirebaseCli(instance, "/hangouts"));
    existingGroups = objectValue(
      readWithFirebaseCli(instance, "/analytics/groups")
    );
    existingHangouts = objectValue(
      readWithFirebaseCli(instance, "/analytics/hangouts")
    );
    writeUpdates = async (updates) => {
      execFileSync(
        "firebase",
        [
          "database:update",
          "/",
          "--instance",
          instance,
          "--data",
          JSON.stringify(updates),
          "--force",
        ],
        {stdio: "inherit", maxBuffer: 20 * 1024 * 1024}
      );
    };
  } else {
    initializeApp();
    const database = getDatabase();
    const [
      groupsSnapshot,
      hangoutsSnapshot,
      analyticsGroupsSnapshot,
      analyticsHangoutsSnapshot,
    ] = await Promise.all([
      database.ref("groups").once("value"),
      database.ref("hangouts").once("value"),
      database.ref("analytics/groups").once("value"),
      database.ref("analytics/hangouts").once("value"),
    ]);
    groups = objectValue(groupsSnapshot.val());
    hangouts = objectValue(hangoutsSnapshot.val());
    existingGroups = objectValue(analyticsGroupsSnapshot.val());
    existingHangouts = objectValue(analyticsHangoutsSnapshot.val());
    writeUpdates = async (updates) => {
      await database.ref().update(updates);
    };
  }
  const updates: Record<string, unknown> = {};
  const earliestHangoutByGroup = new Map<
    string,
    {id: string; createdAt: number; inferred: boolean}
  >();

  for (const [hangoutId, value] of Object.entries(hangouts)) {
    const hangout = objectValue(value);
    const groupId = typeof hangout.group === "string" ?
      hangout.group :
      undefined;
    const sourceCreatedAt = typeof hangout.createdAt === "number" ?
      hangout.createdAt :
      undefined;
    const createdAt = sourceCreatedAt ?? timestampFromPushId(hangoutId);
    if (!groupId || createdAt === undefined) {
      continue;
    }
    const attendeeCount = trueKeyCount(hangout.attendees);
    const minimum = typeof hangout.minAttendees === "number" ?
      hangout.minAttendees :
      2;
    const inferred = sourceCreatedAt === undefined;
    const attendeeStates = Object.fromEntries(
      Object.entries(objectValue(hangout.attendees))
        .filter((entry) => entry[1] === true)
        .map((entry) => [
          entry[0],
          {active: true, joinedAt: baselineAt, inferred: true},
        ])
    );

    if (!existingHangouts[hangoutId]) {
      updates[`analytics/hangouts/${hangoutId}`] = {
        groupId,
        createdAt,
        clientCreatedAt: sourceCreatedAt ?? null,
        createdAtInferred: inferred,
        pollMode: hangout.datetimePollInProgress === true,
        baselineAt,
        baselineQuorum: attendeeCount >= minimum,
        baselineAttendeeCount: attendeeCount,
        baselineScheduled: typeof hangout.time === "number",
        attendeeStates,
        instrumentationVersion: 1,
        updatedAt: baselineAt,
      };
    }

    const earliest = earliestHangoutByGroup.get(groupId);
    if (!earliest || createdAt < earliest.createdAt) {
      earliestHangoutByGroup.set(groupId, {
        id: hangoutId,
        createdAt,
        inferred,
      });
    }
  }

  for (const [groupId, value] of Object.entries(groups)) {
    if (existingGroups[groupId]) {
      continue;
    }
    const group = objectValue(value);
    const sourceCreatedAt = typeof group.createdAt === "number" ?
      group.createdAt :
      undefined;
    const createdAt = sourceCreatedAt ??
      timestampFromPushId(groupId) ??
      baselineAt;
    const firstHangout = earliestHangoutByGroup.get(groupId);
    const baselineMemberIds = Object.fromEntries(
      Object.entries(objectValue(group.members))
        .filter((entry) => entry[1] === true)
        .map((entry) => [entry[0], true])
    );
    updates[`analytics/groups/${groupId}`] = {
      createdAt,
      clientCreatedAt: sourceCreatedAt ?? null,
      createdAtInferred: sourceCreatedAt === undefined,
      baselineAt,
      baselineMemberCount: trueKeyCount(group.members),
      baselineMemberIds,
      memberCount: trueKeyCount(group.members),
      firstHangoutId: firstHangout?.id ?? null,
      firstHangoutSuggestedAt: firstHangout?.createdAt ?? null,
      firstHangoutSuggestedAtInferred: firstHangout?.inferred ?? false,
      instrumentationVersion: 1,
      updatedAt: baselineAt,
    };
  }

  const summary = {
    mode: apply ? "apply" : "dry-run",
    groups: Object.keys(groups).length,
    hangouts: Object.keys(hangouts).length,
    analyticsRecords: Object.keys(updates).length,
    existingRecordsSkipped:
      Object.keys(existingGroups).length + Object.keys(existingHangouts).length,
    baselineAt: new Date(baselineAt).toISOString(),
  };
  console.log(JSON.stringify(summary, null, 2));
  if (!apply) {
    console.log("No data written. Re-run with --apply after reviewing counts.");
    return;
  }

  await writeUpdates(updates);
  console.log("Analytics baseline written.");
}

if (require.main === module) {
  void main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
