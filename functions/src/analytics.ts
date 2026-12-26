/* eslint-disable require-jsdoc */
import {Database} from "firebase-admin/database";
import {
  onValueCreated,
  onValueWritten,
} from "firebase-functions/v2/database";
import * as logger from "firebase-functions/logger";

export const SUSTAINING_WINDOW_DAYS = 30;
export const SUSTAINING_WINDOW_MS =
  SUSTAINING_WINDOW_DAYS * 24 * 60 * 60 * 1000;
export const MEMBER_MILESTONES = [2, 3, 5] as const;

type UnknownRecord = Record<string, unknown>;

function eventTime(value: string | undefined): number {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function objectValue(value: unknown): UnknownRecord {
  return value && typeof value === "object" ? value as UnknownRecord : {};
}

function trueKeyCount(value: unknown): number {
  return Object.values(objectValue(value)).filter((item) => item === true).length;
}

export function hasReachedQuorum(
  attendees: unknown,
  minimum: number
): boolean {
  return trueKeyCount(attendees) >= minimum;
}

function guestCount(guests: unknown): number {
  return Object.values(objectValue(guests)).filter((item) => {
    const guest = objectValue(item);
    return typeof guest.name === "string" && guest.name.trim().length > 0;
  }).length;
}

export function hangoutGoingCount(hangout: unknown): number {
  const value = objectValue(hangout);
  return trueKeyCount(value.attendees) + guestCount(value.guests);
}

export function hangoutHasReachedQuorum(
  hangout: unknown,
  minimum: number
): boolean {
  return hangoutGoingCount(hangout) >= minimum;
}

function guestStateId(guestId: string): string {
  return `guest:${guestId}`;
}

export function deriveQualificationState(
  qualifiedHangoutsValue: unknown
): {
  qualifiedHangouts: UnknownRecord;
  firstQualifiedHangoutId: string | null;
  firstQualifiedAt: number | null;
  secondQualifiedHangoutId: string | null;
  secondQualifiedAt: number | null;
  sustainedWithin30Days: boolean;
} {
  const qualifiedHangouts = objectValue(qualifiedHangoutsValue);
  const ordered = Object.entries(qualifiedHangouts)
    .filter((entry): entry is [string, number] =>
      typeof entry[1] === "number")
    .sort((left, right) => left[1] - right[1]);
  const first = ordered[0];
  const second = ordered[1];
  return {
    qualifiedHangouts,
    firstQualifiedHangoutId: first?.[0] ?? null,
    firstQualifiedAt: first?.[1] ?? null,
    secondQualifiedHangoutId: second?.[0] ?? null,
    secondQualifiedAt: second?.[1] ?? null,
    sustainedWithin30Days: Boolean(
      first && second &&
      second[1] >= first[1] &&
      second[1] - first[1] <= SUSTAINING_WINDOW_MS
    ),
  };
}

async function updateMemberMilestones(
  database: Database,
  groupId: string,
  observedAt: number,
  userId?: string
): Promise<void> {
  const groupSnapshot = await database.ref(`groups/${groupId}`).once("value");
  const group = objectValue(groupSnapshot.val());
  if (!groupSnapshot.exists()) {
    return;
  }

  const memberCount = trueKeyCount(group.members);
  const analyticsRef = database.ref(`analytics/groups/${groupId}`);
  await analyticsRef.transaction((currentValue) => {
    const current = objectValue(currentValue);
    const joins = objectValue(current.joins);
    const baselineMemberIds = objectValue(current.baselineMemberIds);
    const baselineMemberCount = typeof current.baselineMemberCount ===
      "number" ?
      current.baselineMemberCount :
      Object.keys(baselineMemberIds).length;
    const memberMilestones = objectValue(current.memberMilestones);

    if (userId && typeof joins[userId] !== "number") {
      joins[userId] = observedAt;
    }
    const joinedMemberIds = Object.entries(joins)
      .filter((entry) => typeof entry[1] === "number")
      .map((entry) => entry[0]);
    const knownMemberCount = new Set([
      ...Object.keys(baselineMemberIds),
      ...joinedMemberIds,
    ]).size;
    const orderedNewJoins = Object.entries(joins)
      .filter((entry): entry is [string, number] =>
        typeof entry[1] === "number" && baselineMemberIds[entry[0]] !== true)
      .map((entry) => entry[1])
      .sort((left, right) => left - right);
    for (const milestone of MEMBER_MILESTONES) {
      if (baselineMemberCount < milestone &&
          knownMemberCount >= milestone &&
          typeof memberMilestones[String(milestone)] !== "number") {
        const newMembersNeeded = milestone - baselineMemberCount;
        memberMilestones[String(milestone)] =
          orderedNewJoins[newMembersNeeded - 1] ?? observedAt;
      }
    }

    return {
      ...current,
      createdAt: typeof current.createdAt === "number" ?
        current.createdAt :
        (typeof group.createdAt === "number" ? group.createdAt : observedAt),
      joins,
      memberCount,
      memberMilestones,
      updatedAt: observedAt,
    };
  });
}

async function recordFirstHangout(
  database: Database,
  groupId: string,
  hangoutId: string,
  createdAt: number
): Promise<void> {
  await database.ref(`analytics/groups/${groupId}`).transaction((value) => {
    const current = objectValue(value);
    const previous = typeof current.firstHangoutSuggestedAt === "number" ?
      current.firstHangoutSuggestedAt :
      undefined;
    if (previous !== undefined && previous <= createdAt) {
      return current;
    }
    return {
      ...current,
      firstHangoutId: hangoutId,
      firstHangoutSuggestedAt: createdAt,
      updatedAt: createdAt,
    };
  });
}

async function recordGroupQualification(
  database: Database,
  groupId: string,
  hangoutId: string,
  quorumReachedAt: number
): Promise<void> {
  await database.ref(`analytics/groups/${groupId}`).transaction((value) => {
    const current = objectValue(value);
    const qualifiedHangouts = objectValue(current.qualifiedHangouts);
    qualifiedHangouts[hangoutId] = quorumReachedAt;

    return {
      ...current,
      ...deriveQualificationState(qualifiedHangouts),
      updatedAt: quorumReachedAt,
    };
  });
}

async function evaluateQuorum(
  database: Database,
  hangoutId: string,
  observedAt: number,
  allowObservedAtFallback = false
): Promise<void> {
  const snapshot = await database.ref(`hangouts/${hangoutId}`).once("value");
  if (!snapshot.exists()) {
    return;
  }
  const hangout = objectValue(snapshot.val());
  const groupId = typeof hangout.group === "string" ? hangout.group : undefined;
  const minimum = typeof hangout.minAttendees === "number" ?
    hangout.minAttendees :
    2;
  const attendeeCount = hangoutGoingCount(hangout);
  if (!groupId || !hangoutHasReachedQuorum(hangout, minimum)) {
    return;
  }

  const analyticsRef = database.ref(`analytics/hangouts/${hangoutId}`);
  const analyticsSnapshot = await analyticsRef.once("value");
  const analytics = objectValue(analyticsSnapshot.val());
  if (analytics.baselineQuorum === true &&
      typeof analytics.quorumReachedAt !== "number") {
    return;
  }
  const attendeeStates = objectValue(analytics.attendeeStates);
  const activeAttendees = Object.entries(objectValue(hangout.attendees))
    .filter((entry) => entry[1] === true)
    .map((entry) => entry[0]);
  const activeGuests = Object.keys(objectValue(hangout.guests))
    .map((guestId) => guestStateId(guestId));
  const joinedStates = [...activeAttendees, ...activeGuests].flatMap((personId) => {
    const state = objectValue(attendeeStates[personId]);
    return state.active === true && typeof state.joinedAt === "number" ?
      [{joinedAt: state.joinedAt, inferred: state.inferred === true}] :
      [];
  }).sort((left, right) => left.joinedAt - right.joinedAt);
  if (joinedStates.length < minimum && !allowObservedAtFallback) {
    return;
  }
  const thresholdState = joinedStates[minimum - 1];
  const quorumReachedAt = thresholdState &&
    !(allowObservedAtFallback && thresholdState.inferred) ?
    thresholdState.joinedAt :
    observedAt;
  const result = await analyticsRef.transaction((value) => {
    const current = objectValue(value);
    if (typeof current.quorumReachedAt === "number") {
      return;
    }
    return {
      ...current,
      groupId,
      quorumReachedAt,
      quorumSize: attendeeCount,
      minAttendeesAtQuorum: minimum,
      updatedAt: observedAt,
    };
  });

  if (result.committed) {
    await recordGroupQualification(
      database,
      groupId,
      hangoutId,
      quorumReachedAt
    );
  }
}

export function createAnalyticsTriggers(database: Database) {
  const trackGroupCreated = onValueCreated(
    "groups/{groupId}",
    async (event) => {
      const observedAt = eventTime(event.time);
      const groupId = event.params.groupId;
      const group = objectValue(event.data.val());
      const members = objectValue(group.members);
      const joins = Object.fromEntries(
        Object.keys(members)
          .filter((uid) => members[uid] === true)
          .map((uid) => [uid, observedAt])
      );

      await database.ref(`analytics/groups/${groupId}`).transaction((value) => {
        const current = objectValue(value);
        return {
          ...current,
          createdAt: observedAt,
          clientCreatedAt: typeof group.createdAt === "number" ?
            group.createdAt :
            null,
          joins: {...joins, ...objectValue(current.joins)},
          memberCount: trueKeyCount(group.members),
          instrumentationVersion: 1,
          updatedAt: observedAt,
        };
      });
      await updateMemberMilestones(database, groupId, observedAt);
    }
  );

  const trackGroupMemberCreated = onValueCreated(
    "groups/{groupId}/members/{userId}",
    async (event) => {
      if (event.data.val() !== true) {
        return;
      }
      await updateMemberMilestones(
        database,
        event.params.groupId,
        eventTime(event.time),
        event.params.userId
      );
    }
  );

  const trackHangoutCreated = onValueCreated(
    "hangouts/{hangoutId}",
    async (event) => {
      const observedAt = eventTime(event.time);
      const hangoutId = event.params.hangoutId;
      const hangout = objectValue(event.data.val());
      const groupId = typeof hangout.group === "string" ?
        hangout.group :
        undefined;
      if (!groupId) {
        logger.warn("Cannot track hangout without a group", {hangoutId});
        return;
      }
      const initialAttendeeStates = Object.fromEntries(
        Object.entries(objectValue(hangout.attendees))
          .filter((entry) => entry[1] === true)
          .map((entry) => [
            entry[0],
            {active: true, joinedAt: observedAt},
          ])
      );

      await database.ref(`analytics/hangouts/${hangoutId}`).transaction(
        (value) => {
          const current = objectValue(value);
          return {
            ...current,
            attendeeStates: {
              ...initialAttendeeStates,
              ...objectValue(current.attendeeStates),
            },
            groupId,
            createdAt: observedAt,
            clientCreatedAt: typeof hangout.createdAt === "number" ?
              hangout.createdAt :
              null,
            pollMode: hangout.datetimePollInProgress === true,
            scheduledAt: typeof hangout.time === "number" ?
              observedAt :
              (current.scheduledAt ?? null),
            instrumentationVersion: 1,
            updatedAt: observedAt,
          };
        }
      );

      await recordFirstHangout(database, groupId, hangoutId, observedAt);
      const initialMinimum = typeof hangout.minAttendees === "number" ?
        hangout.minAttendees :
        2;
      await evaluateQuorum(
        database,
        hangoutId,
        observedAt,
        hangoutHasReachedQuorum(hangout, initialMinimum)
      );
    }
  );

  const trackHangoutAttendeeChange = onValueWritten(
    "hangouts/{hangoutId}/attendees/{userId}",
    async (event) => {
      const observedAt = eventTime(event.time);
      const stateRef = database.ref(
        `analytics/hangouts/${event.params.hangoutId}/` +
        `attendeeStates/${event.params.userId}`
      );
      if (event.data.after.val() === true) {
        await stateRef.transaction((value) => {
          const current = objectValue(value);
          if (current.active === true &&
              typeof current.joinedAt === "number") {
            return current;
          }
          return {active: true, joinedAt: observedAt};
        });
      } else {
        await stateRef.update({active: false, leftAt: observedAt});
      }
      await evaluateQuorum(
        database,
        event.params.hangoutId,
        observedAt
      );
    }
  );

  const trackHangoutGuestChange = onValueWritten(
    "hangouts/{hangoutId}/guests/{guestId}",
    async (event) => {
      const observedAt = eventTime(event.time);
      const stateRef = database.ref(
        `analytics/hangouts/${event.params.hangoutId}/` +
        `attendeeStates/${guestStateId(event.params.guestId)}`
      );
      const guest = objectValue(event.data.after.val());
      if (typeof guest.name === "string" && guest.name.trim()) {
        await stateRef.transaction((value) => {
          const current = objectValue(value);
          if (current.active === true &&
              typeof current.joinedAt === "number") {
            return current;
          }
          return {active: true, joinedAt: observedAt};
        });
      } else {
        await stateRef.update({active: false, leftAt: observedAt});
      }
      await evaluateQuorum(
        database,
        event.params.hangoutId,
        observedAt
      );
    }
  );

  const trackHangoutMinimumChange = onValueWritten(
    "hangouts/{hangoutId}/minAttendees",
    async (event) => {
      await evaluateQuorum(
        database,
        event.params.hangoutId,
        eventTime(event.time),
        event.data.before.exists()
      );
    }
  );

  const trackHangoutScheduled = onValueWritten(
    "hangouts/{hangoutId}/time",
    async (event) => {
      if (typeof event.data.after.val() !== "number") {
        return;
      }
      const observedAt = eventTime(event.time);
      await database
        .ref(`analytics/hangouts/${event.params.hangoutId}`)
        .transaction((value) => {
          const current = objectValue(value);
          if (typeof current.scheduledAt === "number") {
            return current;
          }
          return {...current, scheduledAt: observedAt, updatedAt: observedAt};
        });
    }
  );

  const trackUserActivity = onValueWritten(
    "users/{userId}/lastActive",
    async (event) => {
      const value = event.data.after.val();
      const timestamp = typeof value === "string" ? Date.parse(value) : NaN;
      if (!Number.isFinite(timestamp)) {
        return;
      }
      const date = new Date(timestamp).toISOString().slice(0, 10);
      await database
        .ref(`analytics/activity/${date}/${event.params.userId}`)
        .set(true);
    }
  );

  return {
    trackGroupCreated,
    trackGroupMemberCreated,
    trackHangoutCreated,
    trackHangoutAttendeeChange,
    trackHangoutGuestChange,
    trackHangoutMinimumChange,
    trackHangoutScheduled,
    trackUserActivity,
  };
}
