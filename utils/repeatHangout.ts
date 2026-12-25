import { Hangout } from '../types';
import { DEFAULT_DURATION_MINUTES, getDurationMinutes } from './duration';

export type HangoutPrefill = {
    name: string;
    location: string;
    info: string;
    time: number;
    durationMinutes: number;
    minAttendees: number;
    maxAttendees: number;
    createdAnonymously: boolean;
};

function activeCount(values?: Record<string, boolean>): number {
    return Object.values(values || {}).filter(value => value === true).length;
}

export function hangoutHappened(
    hangout: Pick<Hangout, 'time' | 'datetimePollInProgress' | 'attendees' | 'minAttendees'>,
    now = Date.now(),
): boolean {
    if (hangout.datetimePollInProgress) {
        return false;
    }
    if (typeof hangout.time !== 'number' || hangout.time > now) {
        return false;
    }
    const minimum = hangout.minAttendees ?? 2;
    return activeCount(hangout.attendees) >= minimum;
}

/**
 * Next future occurrence of the original weekday at the original local time.
 * If that weekday is today and the original time has not passed, use today.
 */
export function nextSameWeekdayTime(originalTime: number, now = Date.now()): number {
    const original = new Date(originalTime);
    const next = new Date(now);
    next.setHours(original.getHours(), original.getMinutes(), 0, 0);

    const daysUntil = (original.getDay() - next.getDay() + 7) % 7;
    next.setDate(next.getDate() + daysUntil);

    if (next.getTime() <= now) {
        next.setDate(next.getDate() + 7);
    }

    return next.getTime();
}

export function repeatHangoutPrefill(
    hangout: Hangout,
    now = Date.now(),
): HangoutPrefill | null {
    if (!hangoutHappened(hangout, now) || typeof hangout.time !== 'number') {
        return null;
    }

    return {
        name: hangout.name || '',
        location: hangout.location || '',
        info: hangout.info || '',
        time: nextSameWeekdayTime(hangout.time, now),
        durationMinutes: getDurationMinutes(hangout.durationMinutes ?? DEFAULT_DURATION_MINUTES),
        minAttendees: hangout.minAttendees ?? 2,
        maxAttendees: hangout.maxAttendees ?? 8,
        createdAnonymously: hangout.createdAnonymously ?? true,
    };
}
