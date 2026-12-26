import { Group, Hangout } from '../types';
import { hangoutGoingCount } from './hangoutGoing';

export const DRIFT_THRESHOLD_MS = 6 * 7 * 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export type DriftStatus = {
  eligible: boolean;
  cycleKey: string | null;
  weeksSince: number | null;
  neverHungOut: boolean;
};

function activeCount(values?: Record<string, boolean>): number {
  return Object.values(values || {}).filter(value => value === true).length;
}

export function getDriftStatus(
  group: Pick<Group, 'createdAt' | 'members'>,
  hangouts: Hangout[],
  now = Date.now(),
): DriftStatus {
  const hasUpcomingPlan = hangouts.some(hangout =>
    hangout.datetimePollInProgress === true ||
    (typeof hangout.time === 'number' && hangout.time > now)
  );
  const qualifyingTimes = hangouts.flatMap(hangout => {
    const minimum = hangout.minAttendees ?? 2;
    return typeof hangout.time === 'number' &&
      hangout.time <= now &&
      hangoutGoingCount(hangout) >= minimum
      ? [hangout.time]
      : [];
  });
  const lastHangoutAt = qualifyingTimes.length > 0
    ? Math.max(...qualifyingTimes)
    : undefined;
  const baseline = lastHangoutAt ?? group.createdAt;
  const neverHungOut = lastHangoutAt === undefined;

  if (
    activeCount(group.members) < 2 ||
    hasUpcomingPlan ||
    typeof baseline !== 'number'
  ) {
    return {
      eligible: false,
      cycleKey: typeof baseline === 'number' ? String(baseline) : null,
      weeksSince: typeof baseline === 'number'
        ? Math.floor((now - baseline) / WEEK_MS)
        : null,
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

export function driftMessage(
  groupName: string,
  status: DriftStatus,
): string {
  if (status.neverHungOut) {
    return `Your ${groupName} group hasn't gotten together yet. Suggest something low-key?`;
  }
  return `Your ${groupName} group hasn't hung out in ${status.weeksSince} weeks. Suggest something low-key?`;
}
