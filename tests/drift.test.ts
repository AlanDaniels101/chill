import { describe, expect, it } from '@jest/globals';
import { getDriftStatus } from '../utils/drift';

describe('getDriftStatus', () => {
    const now = Date.UTC(2026, 11, 26, 16, 0, 0);
    const sixWeeksAgo = now - (6 * 7 * 24 * 60 * 60 * 1000);
    const group = {
        createdAt: sixWeeksAgo - 1000,
        members: { a: true, b: true },
    };

    it('treats a past hangout as having happened when guests complete quorum', () => {
        const status = getDriftStatus(group, [{
            id: 'h1',
            name: 'Board games',
            group: 'g1',
            time: now - 1000,
            minAttendees: 2,
            attendees: { a: true },
            guests: { g1: { name: 'Alex', createdAt: 1 } },
        }], now);

        expect(status.neverHungOut).toBe(false);
        expect(status.weeksSince).toBe(0);
    });
});
