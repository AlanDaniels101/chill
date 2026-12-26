import { describe, expect, it } from '@jest/globals';
import { hangoutGoingCount, hangoutGuestList } from '../utils/hangoutGoing';

describe('hangoutGuestList', () => {
    it('returns trimmed guest names and skips empty records', () => {
        expect(hangoutGuestList({
            g1: { name: '  Alex  ', createdAt: 1 },
            g2: { name: '   ', createdAt: 2 },
        })).toEqual([{ id: 'g1', name: 'Alex' }]);
    });
});

describe('hangoutGoingCount', () => {
    it('counts active attendees and guests', () => {
        expect(hangoutGoingCount({
            attendees: { a: true, b: false, c: true },
            guests: {
                g1: { name: 'Alex', createdAt: 1 },
            },
        })).toBe(3);
    });

    it('returns 0 when nobody has joined', () => {
        expect(hangoutGoingCount({})).toBe(0);
    });
});
