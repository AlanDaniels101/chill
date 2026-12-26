import { initializeTestEnvironment, RulesTestContext } from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';

const PROJECT_ID = 'chill-app-dev';
const DATABASE_URL = 'http://127.0.0.1:9000/?ns=chill-app-dev-default-rtdb';
const FUNCTIONS_BASE = `http://127.0.0.1:5001/${PROJECT_ID}/us-central1`;

let testEnv: any;

async function callFunction(name: string, data: Record<string, unknown>) {
    const response = await fetch(`${FUNCTIONS_BASE}/${name}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data }),
    });
    const body = await response.json() as {
        result?: any;
        error?: { message?: string; status?: string };
    };
    return { status: response.status, body };
}

async function seedHangout(overrides: Record<string, unknown> = {}) {
    const groupId = `invite-group-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const hangoutId = `invite-hangout-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    await testEnv.withSecurityRulesDisabled(async (context: RulesTestContext) => {
        const db = context.database(DATABASE_URL);
        await db.ref(`users/sam`).set({ name: 'Sam' });
        await db.ref(`groups/${groupId}`).set({
            name: 'Book Club',
            createdAt: Date.now(),
            members: { sam: true },
            admins: { sam: true },
        });
        await db.ref(`hangouts/${hangoutId}`).set({
            name: 'Board games',
            info: 'Bring a game if you have a favorite.',
            location: "Sam's apartment",
            time: Date.now() + 86400000,
            durationMinutes: 180,
            group: groupId,
            createdAt: Date.now(),
            createdBy: 'sam',
            createdAnonymously: true,
            minAttendees: 2,
            maxAttendees: 8,
            attendees: { sam: true },
            ...overrides,
        });
    });
    return { groupId, hangoutId };
}

beforeAll(async () => {
    const rules = fs.readFileSync(path.join(__dirname, '../database.rules.json'), 'utf8');
    testEnv = await initializeTestEnvironment({
        projectId: PROJECT_ID,
        database: {
            rules,
            host: 'localhost',
            port: 9000,
        },
    });
});

afterAll(async () => {
    if (testEnv) {
        await testEnv.cleanup();
    }
});

describe('Hangout invite functions', () => {
    it('lets an unauthenticated guest read a hangout without seeing names before quorum', async () => {
        const { hangoutId } = await seedHangout();
        const { status, body } = await callFunction('getHangoutInvite', { hangoutId });

        expect(status).toBe(200);
        expect(body.result.name).toBe('Board games');
        expect(body.result.groupName).toBe('Book Club');
        expect(body.result.goingCount).toBe(1);
        expect(body.result.namesVisible).toBe(false);
        expect(body.result.people).toEqual([]);
    });

    it('records a guest RSVP, reaches quorum, and then reveals names', async () => {
        const { hangoutId } = await seedHangout();
        const rsvp = await callFunction('rsvpHangoutGuest', {
            hangoutId,
            name: '  Alex  ',
        });

        expect(rsvp.status).toBe(200);
        expect(rsvp.body.result.guestId).toEqual(expect.any(String));
        expect(rsvp.body.result.invite.goingCount).toBe(2);
        expect(rsvp.body.result.invite.namesVisible).toBe(true);
        expect(rsvp.body.result.invite.people).toEqual([
            { name: 'Sam' },
            { name: 'Alex' },
        ]);

        let guests: Record<string, { name: string }> | null = null;
        await testEnv.withSecurityRulesDisabled(async (context: RulesTestContext) => {
            guests = (
                await context.database(DATABASE_URL)
                    .ref(`hangouts/${hangoutId}/guests`)
                    .once('value')
            ).val();
        });
        const guestRecords = (guests || {}) as Record<string, { name: string }>;
        expect(Object.values(guestRecords).map(guest => guest.name)).toEqual(['Alex']);

        const deadline = Date.now() + 8000;
        let quorumReachedAt: unknown = null;
        while (Date.now() < deadline) {
            await testEnv.withSecurityRulesDisabled(async (context: RulesTestContext) => {
                quorumReachedAt = (
                    await context.database(DATABASE_URL)
                        .ref(`analytics/hangouts/${hangoutId}/quorumReachedAt`)
                        .once('value')
                ).val();
            });
            if (typeof quorumReachedAt === 'number') break;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        expect(typeof quorumReachedAt).toBe('number');
    });

    it('rejects an empty guest name', async () => {
        const { hangoutId } = await seedHangout();
        const { status, body } = await callFunction('rsvpHangoutGuest', {
            hangoutId,
            name: '   ',
        });
        expect(status).toBeGreaterThanOrEqual(400);
        expect(body.error?.message).toMatch(/name/i);
    });

    it('still lets a signed-in member RSVP the old way', async () => {
        const { hangoutId } = await seedHangout({
            attendees: {},
            createdAnonymously: false,
        });
        const member = testEnv.authenticatedContext('sam');
        await member.database(DATABASE_URL)
            .ref(`hangouts/${hangoutId}/attendees/sam`)
            .set(true);

        const invite = await callFunction('getHangoutInvite', { hangoutId });
        expect(invite.body.result.goingCount).toBe(1);
        expect(invite.body.result.people).toEqual([{ name: 'Sam' }]);
    });
});
