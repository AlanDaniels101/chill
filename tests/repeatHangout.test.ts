import { describe, expect, it } from '@jest/globals';
import {
    hangoutHappened,
    nextSameWeekdayTime,
    repeatHangoutPrefill,
} from '../utils/repeatHangout';
import { Hangout } from '../types';

function localDate(
    year: number,
    monthIndex: number,
    day: number,
    hours: number,
    minutes = 0,
): Date {
    return new Date(year, monthIndex, day, hours, minutes, 0, 0);
}

describe('hangoutHappened', () => {
    const now = localDate(2026, 11, 25, 16, 0).getTime();

    it('is true for a past hangout that reached quorum', () => {
        expect(hangoutHappened({
            time: localDate(2026, 11, 22, 19, 0).getTime(),
            attendees: { a: true, b: true },
            minAttendees: 2,
        }, now)).toBe(true);
    });

    it('is false when the hangout is still upcoming', () => {
        expect(hangoutHappened({
            time: localDate(2026, 11, 29, 19, 0).getTime(),
            attendees: { a: true, b: true },
            minAttendees: 2,
        }, now)).toBe(false);
    });

    it('is false when quorum was never reached', () => {
        expect(hangoutHappened({
            time: localDate(2026, 11, 22, 19, 0).getTime(),
            attendees: { a: true },
            minAttendees: 2,
        }, now)).toBe(false);
    });

    it('counts guests toward quorum', () => {
        expect(hangoutHappened({
            time: localDate(2026, 11, 22, 19, 0).getTime(),
            attendees: { a: true },
            guests: { g1: { name: 'Alex', createdAt: 1 } },
            minAttendees: 2,
        }, now)).toBe(true);
    });

    it('is false while a time poll is still open', () => {
        expect(hangoutHappened({
            time: localDate(2026, 11, 22, 19, 0).getTime(),
            datetimePollInProgress: true,
            attendees: { a: true, b: true },
            minAttendees: 2,
        }, now)).toBe(false);
    });
});

describe('nextSameWeekdayTime', () => {
    it('uses the next matching weekday at the original time of day', () => {
        // Friday Dec 25, 2026, 4:00 PM. Original was Tuesday Dec 22 at 7:00 PM.
        const now = localDate(2026, 11, 25, 16, 0).getTime();
        const original = localDate(2026, 11, 22, 19, 0).getTime();
        const next = new Date(nextSameWeekdayTime(original, now));

        expect(next.getDay()).toBe(2);
        expect(next.getFullYear()).toBe(2026);
        expect(next.getMonth()).toBe(11);
        expect(next.getDate()).toBe(29);
        expect(next.getHours()).toBe(19);
        expect(next.getMinutes()).toBe(0);
    });

    it('uses today when the matching weekday is today and the time is still ahead', () => {
        // Tuesday Dec 29, 2026, 3:00 PM. Original was Tuesday at 7:00 PM.
        const now = localDate(2026, 11, 29, 15, 0).getTime();
        const original = localDate(2026, 11, 22, 19, 0).getTime();
        const next = new Date(nextSameWeekdayTime(original, now));

        expect(next.getDate()).toBe(29);
        expect(next.getHours()).toBe(19);
    });

    it('skips to the following week when today\'s matching time has already passed', () => {
        // Tuesday Dec 29, 2026, 8:00 PM. Original was Tuesday at 7:00 PM.
        const now = localDate(2026, 11, 29, 20, 0).getTime();
        const original = localDate(2026, 11, 22, 19, 0).getTime();
        const next = new Date(nextSameWeekdayTime(original, now));

        expect(next.getDate()).toBe(5);
        expect(next.getMonth()).toBe(0);
        expect(next.getFullYear()).toBe(2027);
        expect(next.getHours()).toBe(19);
    });
});

describe('repeatHangoutPrefill', () => {
    const now = localDate(2026, 11, 25, 16, 0).getTime();
    const hangout: Hangout = {
        id: 'h1',
        name: 'Trivia',
        group: 'g1',
        time: localDate(2026, 11, 22, 19, 0).getTime(),
        location: 'The Pub',
        info: 'Bring cash',
        durationMinutes: 120,
        minAttendees: 3,
        maxAttendees: 6,
        createdAnonymously: false,
        attendees: { a: true, b: true, c: true },
    };

    it('copies place and other details onto the next matching weekday', () => {
        const prefill = repeatHangoutPrefill(hangout, now);
        expect(prefill).not.toBeNull();
        expect(prefill?.name).toBe('Trivia');
        expect(prefill?.location).toBe('The Pub');
        expect(prefill?.info).toBe('Bring cash');
        expect(prefill?.durationMinutes).toBe(120);
        expect(prefill?.minAttendees).toBe(3);
        expect(prefill?.maxAttendees).toBe(6);
        expect(prefill?.createdAnonymously).toBe(false);

        const next = new Date(prefill!.time);
        expect(next.getDay()).toBe(2);
        expect(next.getDate()).toBe(29);
        expect(next.getHours()).toBe(19);
    });

    it('returns null when the hangout did not happen', () => {
        expect(repeatHangoutPrefill({
            ...hangout,
            attendees: { a: true },
        }, now)).toBeNull();
    });

    it('treats a hangout as happened when guests complete quorum', () => {
        expect(repeatHangoutPrefill({
            ...hangout,
            attendees: { a: true },
            guests: {
                g1: { name: 'Alex', createdAt: 1 },
                g2: { name: 'Sam', createdAt: 2 },
            },
        }, now)).not.toBeNull();
    });
});
