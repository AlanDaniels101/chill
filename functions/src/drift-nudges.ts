/* eslint-disable require-jsdoc */
import {Database} from "firebase-admin/database";
import {Messaging} from "firebase-admin/messaging";
import {onValueCreated} from "firebase-functions/v2/database";
import {onSchedule} from "firebase-functions/v2/scheduler";
import * as logger from "firebase-functions/logger";
import {formatInTimeZone} from "date-fns-tz";

const TIME_ZONE = "America/Toronto";
export const DRIFT_THRESHOLD_MS = 6 * 7 * 24 * 60 * 60 * 1000;
export const ROTATION_WAIT_MS = 3 * 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

type UnknownRecord = Record<string, unknown>;

export interface DriftEvaluation {
  eligible: boolean;
  cycleKey: string | null;
  weeksSince: number | null;
  neverHungOut: boolean;
}

export interface RotationCandidate {
  userId: string;
  lastOrganizedAt: number | null;
}

function objectValue(value: unknown): UnknownRecord {
  return value && typeof value === "object" ? value as UnknownRecord : {};
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ?
    value :
    undefined;
}

function activeCount(value: unknown): number {
  return Object.values(objectValue(value))
    .filter((item) => item === true)
    .length;
}

function hangoutGoingCount(hangout: UnknownRecord): number {
  const guests = Object.values(objectValue(hangout.guests)).filter((item) => {
    const guest = objectValue(item);
    return typeof guest.name === "string" && guest.name.trim().length > 0;
  }).length;
  return activeCount(hangout.attendees) + guests;
}

export function evaluateDrift(
  groupValue: unknown,
  hangoutValues: unknown[],
  now: number
): DriftEvaluation {
  const group = objectValue(groupValue);
  const memberCount = activeCount(group.members);
  const createdAt = numberValue(group.createdAt);
  const hangouts = hangoutValues.map(objectValue);
  const hasUpcomingPlan = hangouts.some((hangout) =>
    hangout.datetimePollInProgress === true ||
    (numberValue(hangout.time) ?? 0) > now
  );
  const qualifyingTimes = hangouts.flatMap((hangout) => {
    const time = numberValue(hangout.time);
    const minimum = numberValue(hangout.minAttendees) ?? 2;
    return time !== undefined &&
      time <= now &&
      hangoutGoingCount(hangout) >= minimum ?
      [time] :
      [];
  });
  const lastHangoutAt = qualifyingTimes.length > 0 ?
    Math.max(...qualifyingTimes) :
    undefined;
  const baseline = lastHangoutAt ?? createdAt;
  const neverHungOut = lastHangoutAt === undefined;

  if (memberCount < 2 || hasUpcomingPlan || baseline === undefined) {
    return {
      eligible: false,
      cycleKey: baseline === undefined ? null : String(baseline),
      weeksSince: baseline === undefined ? null : Math.floor((now - baseline) / WEEK_MS),
      neverHungOut,
    };
  }

  const elapsed = now - baseline;
  return {
    eligible: elapsed >= DRIFT_THRESHOLD_MS,
    cycleKey: String(baseline),
    weeksSince: Math.max(0, Math.floor(elapsed / WEEK_MS)),
    neverHungOut,
  };
}

export function sortRotationCandidates(
  candidates: RotationCandidate[]
): RotationCandidate[] {
  return [...candidates].sort((left, right) => {
    if (left.lastOrganizedAt === null && right.lastOrganizedAt !== null) {
      return -1;
    }
    if (left.lastOrganizedAt !== null && right.lastOrganizedAt === null) {
      return 1;
    }
    const timeDifference =
      (left.lastOrganizedAt ?? 0) - (right.lastOrganizedAt ?? 0);
    return timeDifference || left.userId.localeCompare(right.userId);
  });
}

export function isPushEligible(
  userValue: unknown,
  groupId: string
): boolean {
  const user = objectValue(userValue);
  const preferences = objectValue(user.notificationPreferences);
  return preferences[groupId] === true &&
    typeof user.fcmToken === "string" &&
    user.fcmToken.length > 0;
}

export function driftBody(
  groupName: string,
  evaluation: DriftEvaluation
): string {
  if (evaluation.neverHungOut) {
    return `Your ${groupName} group hasn't gotten together yet. ` +
      "Suggest something low-key?";
  }
  return `Your ${groupName} group hasn't hung out in ` +
    `${evaluation.weeksSince} weeks. Suggest something low-key?`;
}

export function driftStateAfterFailedPush(
  previousDrift: unknown,
  sameCycle: boolean,
  cycleKey: string,
  userId: string
): UnknownRecord {
  const state: UnknownRecord = sameCycle ?
    {...objectValue(previousDrift)} :
    {cycleKey};
  return {
    ...state,
    pushedUserIds: {...objectValue(state.pushedUserIds), [userId]: true},
  };
}

function latestOrganizerTimes(
  hangouts: UnknownRecord[]
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const hangout of hangouts) {
    const userId = typeof hangout.createdBy === "string" ?
      hangout.createdBy :
      undefined;
    const createdAt = numberValue(hangout.createdAt);
    if (!userId || createdAt === undefined) {
      continue;
    }
    result[userId] = Math.max(result[userId] ?? 0, createdAt);
  }
  return result;
}

function dateKey(now: number): string {
  return formatInTimeZone(now, TIME_ZONE, "yyyy-MM-dd");
}

export function createDriftNudges(database: Database, messaging: Messaging) {
  return onSchedule(
    {
      schedule: "0 11 * * *",
      timeZone: TIME_ZONE,
      retryCount: 3,
    },
    async () => {
      const now = Date.now();
      const today = dateKey(now);
      const [groupsSnapshot, hangoutsSnapshot, usersSnapshot] =
        await Promise.all([
          database.ref("groups").once("value"),
          database.ref("hangouts").once("value"),
          database.ref("users").once("value"),
        ]);
      const groups = objectValue(groupsSnapshot.val());
      const allHangouts = objectValue(hangoutsSnapshot.val());
      const users = objectValue(usersSnapshot.val());

      for (const groupId of Object.keys(groups).sort()) {
        const group = objectValue(groups[groupId]);
        const hangoutIds = Object.keys(objectValue(group.hangouts));
        const hangouts = hangoutIds
          .map((id) => objectValue(allHangouts[id]))
          .filter((hangout) => Object.keys(hangout).length > 0);
        const evaluation = evaluateDrift(group, hangouts, now);
        if (!evaluation.eligible || !evaluation.cycleKey) {
          continue;
        }

        const driftRef = database.ref(`analytics/groups/${groupId}/drift`);
        const drift = objectValue((await driftRef.once("value")).val());
        const sameCycle = drift.cycleKey === evaluation.cycleKey;
        const lastPushAt = sameCycle ? numberValue(drift.lastPushAt) : undefined;
        if (lastPushAt !== undefined &&
            now - lastPushAt < ROTATION_WAIT_MS) {
          continue;
        }

        const pushedUserIds = sameCycle ?
          objectValue(drift.pushedUserIds) :
          {};
        const organizerTimes = latestOrganizerTimes(hangouts);
        const candidates = sortRotationCandidates(
          Object.entries(objectValue(group.members))
            .filter(([, member]) => member === true)
            .flatMap(([userId]) => {
              const user = objectValue(users[userId]);
              return isPushEligible(user, groupId) &&
                pushedUserIds[userId] !== true ?
                [{
                  userId,
                  lastOrganizedAt: organizerTimes[userId] ?? null,
                }] :
                [];
            })
        );
        const candidate = candidates[0];
        if (!candidate) {
          continue;
        }

        const dailyRef = database.ref(
          `analytics/driftUserPushes/${today}/${candidate.userId}`
        );
        if ((await dailyRef.once("value")).exists()) {
          continue;
        }

        const user = objectValue(users[candidate.userId]);
        const token = user.fcmToken as string;
        const groupName = typeof group.name === "string" ?
          group.name :
          "friend";
        const body = driftBody(groupName, evaluation);

        // Reserve before sending so scheduler retries cannot duplicate a push.
        await database.ref().update({
          [`analytics/driftUserPushes/${today}/${candidate.userId}`]: groupId,
          [`analytics/groups/${groupId}/drift/cycleKey`]:
            evaluation.cycleKey,
          [`analytics/groups/${groupId}/drift/lastPushAt`]: now,
          [`analytics/groups/${groupId}/drift/lastPushRecipient`]:
            candidate.userId,
          [`analytics/groups/${groupId}/drift/pushedUserIds/` +
            candidate.userId]: true,
          [`analytics/groups/${groupId}/drift/pushCount`]:
            sameCycle ? (numberValue(drift.pushCount) ?? 0) + 1 : 1,
        });

        try {
          await messaging.send({
            token,
            notification: {title: "A gentle nudge", body},
            data: {
              groupId,
              type: "drift_nudge",
              title: "A gentle nudge",
              body,
              click_action: "OPEN_GROUP",
            },
            android: {
              priority: "normal",
              notification: {
                clickAction: "OPEN_GROUP",
                channelId: "hangouts",
                icon: "notification_icon",
                color: "#7dacf9",
              },
            },
            apns: {
              headers: {"apns-priority": "5"},
              payload: {
                aps: {
                  sound: "default",
                  badge: 0,
                  contentAvailable: true,
                },
              },
            },
          });
          logger.info("Sent drift nudge", {
            groupId,
            recipient: candidate.userId,
            cycleKey: evaluation.cycleKey,
          });
        } catch (error) {
          logger.error("Failed to send drift nudge", {
            groupId,
            recipient: candidate.userId,
            error,
          });
          // Skip this member for the cycle so a stale token cannot block
          // the group's rotation or the groups after it.
          await Promise.all([
            dailyRef.remove(),
            driftRef.set(driftStateAfterFailedPush(
              drift,
              sameCycle,
              evaluation.cycleKey,
              candidate.userId
            )),
          ]);
        }
      }
    }
  );
}

export function createDriftResetTrigger(database: Database) {
  return onValueCreated("hangouts/{hangoutId}", async (event) => {
    const hangout = objectValue(event.data.val());
    const groupId = typeof hangout.group === "string" ?
      hangout.group :
      undefined;
    if (!groupId) {
      return;
    }

    // A new suggestion ends the current rotation. Clear member dismissals so
    // a failed plan can later begin a visibly fresh drift cycle.
    const members = objectValue(
      (await database.ref(`groups/${groupId}/members`).once("value")).val()
    );
    const updates: Record<string, null> = {
      [`analytics/groups/${groupId}/drift`]: null,
    };
    for (const [userId, member] of Object.entries(members)) {
      if (member === true) {
        updates[`users/${userId}/driftDismissals/${groupId}`] = null;
      }
    }
    await database.ref().update(updates);
  });
}
