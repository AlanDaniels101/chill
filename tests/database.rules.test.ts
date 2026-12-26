import { initializeTestEnvironment, assertFails, assertSucceeds, RulesTestContext } from '@firebase/rules-unit-testing';
import { beforeAll, afterAll, describe, beforeEach, it, expect } from '@jest/globals';
import * as fs from 'fs';
import * as path from 'path';

let testEnv: any;

const TEST_UID = 'test-user-123';
const OTHER_UID = 'other-user-456';
const TEST_GROUP_ID = 'test-group-123';
const TEST_HANGOUT_ID = 'test-hangout-123';
const TEST_GROUP_ADMIN_UID = 'test-group-admin-123';
const TEST_GROUP_MEMBER_UID = 'test-group-member-123';
const DEFAULT_DATABASE_URL =
    'http://127.0.0.1:9000/?ns=chill-app-dev-default-rtdb';


beforeAll(async () => {
    const rules = fs.readFileSync(path.join(__dirname, '../database.rules.json'), 'utf8');
    testEnv = await initializeTestEnvironment({
        projectId: 'chill-app-dev',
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

const readWithoutRules = async (
    pathValue: string,
    databaseUrl?: string
) => {
    let value: unknown;
    await testEnv.withSecurityRulesDisabled(async (context: RulesTestContext) => {
        value = (
            await context.database(databaseUrl).ref(pathValue).once('value')
        ).val();
    });
    return value;
};

const waitForValue = async (
    pathValue: string,
    predicate: (value: any) => boolean,
    timeoutMs = 8000,
    databaseUrl?: string
) => {
    const deadline = Date.now() + timeoutMs;
    let lastValue: unknown;
    while (Date.now() < deadline) {
        const value = await readWithoutRules(pathValue, databaseUrl);
        lastValue = value;
        if (predicate(value)) return value;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(
        `Timed out waiting for ${pathValue}; last value: ${JSON.stringify(lastValue)}`
    );
};

describe('User collection rules', () => {
    beforeEach(async () => {
        testEnv.withSecurityRulesDisabled(async (context: RulesTestContext) => {
            const db = context.database();
            const userRef = db.ref(`users/${TEST_UID}`);
            await userRef.set({
                name: 'Test User',
                createdAt: Date.now()
            });
            const otherUserRef = db.ref(`users/${OTHER_UID}`);
            await otherUserRef.set({
                name: 'Other User',
                createdAt: Date.now()
            });
        });
    });

    it('should not allow reading /users', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        const db = context.database();
        const userRef = db.ref('users');
        await assertFails(userRef.once('value'));
    });

    it('should not allow writing /users', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        const db = context.database();
        const userRef = db.ref('users');
        await assertFails(userRef.set({ name: 'Test User' }));
    });
    
    it('should allow user to read their own data', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        const db = context.database();
        const userRef = db.ref(`users/${TEST_UID}`);
        await assertSucceeds(userRef.once('value'));
    });
    
    it('should not allow user to read other user data', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        const db = context.database();
        const otherUserRef = db.ref(`users/${OTHER_UID}`);
        await assertFails(otherUserRef.once('value'));
    });

    it('should allow user to write their own data', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        const db = context.database();
        const userRef = db.ref(`users/${TEST_UID}`);
        await assertSucceeds(userRef.set({ name: 'My New Name' }));
    });

    it('should not allow user to write other user data', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        const db = context.database();
        const otherUserRef = db.ref(`users/${OTHER_UID}`);
        await assertFails(otherUserRef.set({ name: 'Other User' }));
    });

    it('should allow user to read other user\'s name', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        const db = context.database();
        const otherUserRef = db.ref(`users/${OTHER_UID}/name`);
        await assertSucceeds(otherUserRef.once('value'));
    });

    it('should allow user to read other user\'s profile image', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        const db = context.database();
        const otherUserRef = db.ref(`users/${OTHER_UID}/profileImage`);
        await assertSucceeds(otherUserRef.once('value'));
    });

    it('should not allow user to write other user\'s profile image', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        const db = context.database();
        const otherUserRef = db.ref(`users/${OTHER_UID}/profileImage`);
        await assertFails(otherUserRef.set('https://example.com/evil.jpg'));
    });
    
});

describe('Analytics collection rules', () => {
    beforeEach(async () => {
        await testEnv.withSecurityRulesDisabled(async (context: RulesTestContext) => {
            await context.database().ref('analytics/groups/example').set({
                createdAt: Date.now(),
                memberCount: 2,
            });
        });
    });

    it('should not allow authenticated clients to read analytics', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        await assertFails(context.database().ref('analytics').once('value'));
    });

    it('should not allow authenticated clients to write analytics', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        await assertFails(
            context.database().ref('analytics/groups/example/memberCount').set(3)
        );
    });
});

describe('Analytics function triggers', () => {
    it('records quorum once across attendee removal and rejoin', async () => {
        const groupId = 'analytics-trigger-group';
        const hangoutId = 'analytics-trigger-hangout';
        await testEnv.withSecurityRulesDisabled(async (context: RulesTestContext) => {
            const db = context.database(DEFAULT_DATABASE_URL);
            await db.ref(`groups/${groupId}`).set({
                name: 'Analytics Group',
                createdAt: Date.now(),
                admins: { creator: true },
                members: { creator: true, friend: true },
            });
            await db.ref(`hangouts/${hangoutId}`).set({
                name: 'Analytics Hangout',
                group: groupId,
                createdAt: Date.now(),
                createdBy: 'creator',
                minAttendees: 2,
                attendees: { creator: true },
            });
            await db.ref(`hangouts/${hangoutId}/attendees/friend`).set(true);
        });

        const first = await waitForValue(
            `analytics/hangouts/${hangoutId}`,
            value => typeof value?.quorumReachedAt === 'number',
            8000,
            DEFAULT_DATABASE_URL
        ) as any;

        await testEnv.withSecurityRulesDisabled(async (context: RulesTestContext) => {
            const attendeeRef = context.database(DEFAULT_DATABASE_URL).ref(
                `hangouts/${hangoutId}/attendees/friend`
            );
            await attendeeRef.remove();
            await attendeeRef.set(true);
        });

        await new Promise(resolve => setTimeout(resolve, 500));
        const afterRejoin = await readWithoutRules(
            `analytics/hangouts/${hangoutId}`,
            DEFAULT_DATABASE_URL
        ) as any;
        expect(afterRejoin.quorumReachedAt).toBe(first.quorumReachedAt);
    }, 12000);

    it('records quorum when lowering the attendee minimum crosses it', async () => {
        const groupId = 'analytics-minimum-group';
        const hangoutId = 'analytics-minimum-hangout';
        await testEnv.withSecurityRulesDisabled(async (context: RulesTestContext) => {
            const db = context.database(DEFAULT_DATABASE_URL);
            await db.ref(`groups/${groupId}`).set({
                name: 'Minimum Group',
                createdAt: Date.now(),
                admins: { creator: true },
                members: { creator: true, friend: true },
            });
            await db.ref(`hangouts/${hangoutId}`).set({
                name: 'Minimum Hangout',
                group: groupId,
                createdAt: Date.now(),
                createdBy: 'creator',
                minAttendees: 3,
                attendees: { creator: true, friend: true },
            });
        });

        await new Promise(resolve => setTimeout(resolve, 500));
        const before = await readWithoutRules(
            `analytics/hangouts/${hangoutId}/quorumReachedAt`,
            DEFAULT_DATABASE_URL
        );
        expect(before).toBeNull();

        await testEnv.withSecurityRulesDisabled(async (context: RulesTestContext) => {
            await context.database(DEFAULT_DATABASE_URL)
                .ref(`hangouts/${hangoutId}/minAttendees`)
                .set(2);
        });
        const after = await waitForValue(
            `analytics/hangouts/${hangoutId}`,
            value => typeof value?.quorumReachedAt === 'number',
            8000,
            DEFAULT_DATABASE_URL
        ) as any;
        expect(after.minAttendeesAtQuorum).toBe(2);
        expect(after.quorumSize).toBe(2);
    }, 12000);
});

describe('Group collection rules', () => {
    beforeEach(async () => {
        await testEnv.withSecurityRulesDisabled(async (context: RulesTestContext) => {
            const db = context.database();
            const groupRef = db.ref(`groups/${TEST_GROUP_ID}`);
            await groupRef.set({
                name: 'Test Group',
                createdAt: Date.now(),
                members: {
                    [TEST_GROUP_ADMIN_UID]: true,
                    [TEST_GROUP_MEMBER_UID]: true
                },
                admins: {
                    [TEST_GROUP_ADMIN_UID]: true
                }
            });

            const groupAdminRef = db.ref(`users/${TEST_GROUP_ADMIN_UID}`);
            await groupAdminRef.set({
                name: 'Test Group Admin',
                createdAt: Date.now()
            });

            const groupMemberRef = db.ref(`users/${TEST_GROUP_MEMBER_UID}`);
            await groupMemberRef.set({
                name: 'Test Group Member',
                createdAt: Date.now()
            });

            const unrelatedUserRef = db.ref(`users/${OTHER_UID}`);
            await unrelatedUserRef.set({
                name: 'Unrelated User',
                createdAt: Date.now()
            });
        });
    });

    it('should not allow reading /groups', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        const db = context.database();
        const groupRef = db.ref('groups');
        await assertFails(groupRef.once('value'));
    });

    it('should not allow writing /groups', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        const db = context.database();
        const groupRef = db.ref('groups');
        await assertFails(groupRef.set({ name: 'Test Group' }));
    });

    it('should not allow unauthenticated users to read /groups', async () => {
        const context = testEnv.unauthenticatedContext();
        const db = context.database();
        const groupRef = db.ref('groups');
        await assertFails(groupRef.once('value'));
    });

    it('should allow group members to read their group', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_MEMBER_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}`);
        await assertSucceeds(groupRef.once('value'));
    });

    // The join flows read a group before the user is a member of it
    it('should allow non-members to read a group by id', async () => {
        const context = testEnv.authenticatedContext(OTHER_UID);
        const db = context.database();
        await assertSucceeds(db.ref(`groups/${TEST_GROUP_ID}`).once('value'));
        await assertSucceeds(db.ref(`groups/${TEST_GROUP_ID}/name`).once('value'));
    });

    it('should not allow unauthenticated users to read a group by id', async () => {
        const context = testEnv.unauthenticatedContext();
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}`);
        await assertFails(groupRef.once('value'));
    });
    
    it('should allow users to create a group', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        const db = context.database();
        const newGroupRef = db.ref('groups');
        await assertSucceeds(newGroupRef.push({
            name: 'Test Group',
            createdAt: Date.now(),
            members: {
                [TEST_UID]: true,
            },
            admins: {
                [TEST_UID]: true
            }
        }));
    });

    it('should enforce the group schema', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        const db = context.database();
        const groupRef = db.ref('groups/new-test-group-123');

        // Should fail - missing required fields
        await assertFails(groupRef.set({}));
        await assertFails(groupRef.set({ name: 'Test Group' }));
        await assertFails(groupRef.set({ 
            name: 'Test Group',
            createdAt: Date.now()
        }));
        await assertFails(groupRef.set({ 
            name: 'Test Group',
            createdAt: Date.now(),
            members: { [TEST_UID]: true }
        }));

        // Should fail - invalid data types
        await assertFails(groupRef.set({ 
            name: 123, // name should be string
            createdAt: Date.now(),
            members: { [TEST_UID]: true },
            admins: { [TEST_UID]: true }
        }));
        await assertFails(groupRef.set({ 
            name: 'Test Group',
            createdAt: 'not a number', // createdAt should be number
            members: { [TEST_UID]: true },
            admins: { [TEST_UID]: true }
        }));
        await assertFails(groupRef.set({ 
            name: 'Test Group',
            createdAt: Date.now(),
            members: { [TEST_UID]: 'not a boolean' }, // should be boolean
            admins: { [TEST_UID]: true }
        }));
        await assertFails(groupRef.set({ 
            name: 'Test Group',
            createdAt: Date.now(),
            members: { [TEST_UID]: true },
            admins: { [TEST_UID]: 'not a boolean' } // should be boolean
        }));

        // Should succeed - all required fields with correct types
        await assertSucceeds(groupRef.set({ 
            name: 'Test Group',
            createdAt: Date.now(),
            members: { [TEST_UID]: true },
            admins: { [TEST_UID]: true }
        }));

        // createdAt is optional so existing groups, which never had one, remain editable
        await assertSucceeds(groupRef.set({
            name: 'Test Group',
            members: { [TEST_UID]: true },
            admins: { [TEST_UID]: true }
        }));
    });

    it('should not allow non-admins to edit a group', async () => {
        const context = testEnv.authenticatedContext(OTHER_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}`);
        await assertFails(groupRef.update({ name: 'New Group Name' }));
    });

    it('should allow admins to edit a group', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_ADMIN_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}`);
        await assertSucceeds(groupRef.update({ name: 'New Group Name' }));
    });

    it('should allow admins to set a group icon', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_ADMIN_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}`);
        await assertSucceeds(groupRef.update({
            icon: { type: 'image', value: 'https://example.com/group.jpg' }
        }));
    });

    it('should allow admins to edit a group that has no createdAt', async () => {
        await testEnv.withSecurityRulesDisabled(async (context: RulesTestContext) => {
            await context.database().ref(`groups/${TEST_GROUP_ID}`).set({
                name: 'Test Group',
                members: {
                    [TEST_GROUP_ADMIN_UID]: true,
                    [TEST_GROUP_MEMBER_UID]: true
                },
                admins: {
                    [TEST_GROUP_ADMIN_UID]: true
                }
            });
        });

        const context = testEnv.authenticatedContext(TEST_GROUP_ADMIN_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}`);
        await assertSucceeds(groupRef.update({
            icon: { type: 'image', value: 'https://example.com/group.jpg' }
        }));
    });

    it('should not allow non-admins to delete a group', async () => {
        const context = testEnv.authenticatedContext(OTHER_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}`);
        await assertFails(groupRef.remove());
    });

    it('should allow admins to delete a group', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_ADMIN_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}`);
        await assertSucceeds(groupRef.remove());
    });
    
    // TODO: Consider a system where only admins can add users to a group
    it('should allow users to add themselves to a group', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}/members/${TEST_UID}`);
        await assertSucceeds(groupRef.set(true));
    });
    
    it('should not allow users to add other users to a group', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}/members/${OTHER_UID}`);
        await assertFails(groupRef.set(true));
    });

    it('should not allow unauthenticated users to add users to a group', async () => {
        const context = testEnv.unauthenticatedContext();
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}/members/${TEST_UID}`);
        await assertFails(groupRef.set(true));
    });
    
    it('should allow users to remove themselves from a group', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_MEMBER_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}/members/${TEST_GROUP_MEMBER_UID}`);
        await assertSucceeds(groupRef.remove());
    });
    
    it('should not allow users to remove other users from a group', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_MEMBER_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}/members/${TEST_GROUP_ADMIN_UID}`);
        await assertFails(groupRef.remove());
    });

    it('should enforce that the members in the group are boolean values', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_ADMIN_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}/members/${TEST_GROUP_MEMBER_UID}`);
        await assertFails(groupRef.set('not a boolean'));
    });
    
    it('should allow admins to add admins to a group', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_ADMIN_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}/admins/${TEST_UID}`);
        await assertSucceeds(groupRef.set(true));
    });

    it('should not allow non-admins to add admins to a group', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_MEMBER_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}/admins/${TEST_UID}`);
        await assertFails(groupRef.set(true));
    });

    it('should allow admins to remove admins from a group', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_ADMIN_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}/admins/${TEST_UID}`);
        await assertSucceeds(groupRef.set(true));
        await assertSucceeds(groupRef.remove());
    });
    
    it('should not allow non-admins to remove admins from a group', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_MEMBER_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}/admins/${TEST_GROUP_ADMIN_UID}`);
        await assertFails(groupRef.remove());
    });

    it('should enforce that the admins in the group are boolean values', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_ADMIN_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}/admins/${TEST_GROUP_MEMBER_UID}`);
        await assertFails(groupRef.set('not a boolean'));
    });

    it('should allow group members to add hangouts to a group', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_MEMBER_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}/hangouts/${TEST_HANGOUT_ID}`);
        await assertSucceeds(groupRef.set(true));
    });

    it('should enforce that the hangouts in the group are boolean values', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_MEMBER_UID);
        const db = context.database();
        const groupRef = db.ref(`groups/${TEST_GROUP_ID}/hangouts/${TEST_HANGOUT_ID}`);
        await assertFails(groupRef.set('not a boolean'));
    });
});

describe('Hangout collection rules', () => {
    beforeEach(async () => {
        await testEnv.withSecurityRulesDisabled(async (context: RulesTestContext) => {
            const db = context.database();
            const groupRef = db.ref(`groups/${TEST_GROUP_ID}`);
            await groupRef.set({
                name: 'Test Group',
                createdAt: Date.now(),
                members: {
                    [TEST_GROUP_ADMIN_UID]: true,
                    [TEST_GROUP_MEMBER_UID]: true
                },
                admins: {
                    [TEST_GROUP_ADMIN_UID]: true
                }
            });

            const groupAdminRef = db.ref(`users/${TEST_GROUP_ADMIN_UID}`);
            await groupAdminRef.set({
                name: 'Test Group Admin',
                createdAt: Date.now()
            });

            const groupMemberRef = db.ref(`users/${TEST_GROUP_MEMBER_UID}`);
            await groupMemberRef.set({
                name: 'Test Group Member',
                createdAt: Date.now()
            });

            const unrelatedUserRef = db.ref(`users/${OTHER_UID}`);
            await unrelatedUserRef.set({
                name: 'Unrelated User',
                createdAt: Date.now()
            });

            const hangoutRef = db.ref(`hangouts/${TEST_HANGOUT_ID}`);
            await hangoutRef.set({
                name: 'Test Hangout',
                createdAt: Date.now(),
                group: TEST_GROUP_ID,
                createdBy: TEST_GROUP_MEMBER_UID,
                createdAnonymously: false,
                attendees: {
                    [TEST_GROUP_MEMBER_UID]: true
                }
            });
        });
    });

    it('should not allow reading /hangouts', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        const db = context.database();
        const hangoutRef = db.ref('hangouts');
        await assertFails(hangoutRef.once('value'));
    });

    it('should not allow writing /hangouts', async () => {
        const context = testEnv.authenticatedContext(TEST_UID);
        const db = context.database();
        const hangoutRef = db.ref('hangouts');
        await assertFails(hangoutRef.set({ name: 'Test Hangout' }));
    });
    
    it('should allow group members to read the hangouts in their group', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_MEMBER_UID);
        const db = context.database();
        const hangoutRef = db.ref(`hangouts/${TEST_HANGOUT_ID}`);
        await assertSucceeds(hangoutRef.once('value'));
    });

    it('should not allow users outside of the group to read the hangouts in the group', async () => {
        const context = testEnv.authenticatedContext(OTHER_UID);
        const db = context.database();
        const hangoutRef = db.ref(`hangouts/${TEST_HANGOUT_ID}`);
        await assertFails(hangoutRef.once('value'));
    });

    it('should allow group members to create a hangout in their group', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_MEMBER_UID);
        const db = context.database();
        const hangoutRef = db.ref('hangouts/new-hangout-123');
        await assertSucceeds(hangoutRef.set({ name: 'New Test Hangout',
            createdAt: Date.now(),
            group: TEST_GROUP_ID,
            createdBy: TEST_GROUP_MEMBER_UID,
            createdAnonymously: false
        }));
    });
    
    it('should not allow users outside of the group to create a hangout in the group', async () => {
        const context = testEnv.authenticatedContext(OTHER_UID);
        const db = context.database();
        const hangoutRef = db.ref('hangouts/new-hangout-123');
        await assertFails(hangoutRef.set({ name: 'New Test Hangout',
            createdAt: Date.now(),
            group: TEST_GROUP_ID,
            createdBy: OTHER_UID,
            createdAnonymously: false
        }));
    });
    
    it('should allow group members to edit certain fields of a hangout', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_MEMBER_UID);
        const db = context.database();
        const hangoutRef = db.ref(`hangouts/${TEST_HANGOUT_ID}`);

        // Should succeed - editing allowed fields
        await assertSucceeds(hangoutRef.child('name').set('Edited Test Hangout'));
        await assertSucceeds(hangoutRef.child('info').set('Bring snacks'));
        await assertSucceeds(hangoutRef.child('durationMinutes').set(120));
        await assertSucceeds(hangoutRef.child('time').set(Date.now() + 86400000));
        await assertSucceeds(hangoutRef.child('timeUpdatedBy').set(TEST_GROUP_MEMBER_UID));
        await assertSucceeds(hangoutRef.child('durationUpdatedBy').set(TEST_GROUP_MEMBER_UID));

        // Should fail - editing protected fields
        await assertFails(hangoutRef.child('group').set('new-group-id'));
        await assertFails(hangoutRef.child('createdBy').set(OTHER_UID));
        await assertFails(hangoutRef.child('createdAnonymously').set(true));
        await assertFails(hangoutRef.child('timeUpdatedBy').set(OTHER_UID));
        await assertFails(hangoutRef.child('durationUpdatedBy').set(OTHER_UID));
        await assertFails(hangoutRef.update({
            name: 'New Name',
            group: 'new-group-id'
        }));
    });

    it('should allow the creator of the hangout to delete it', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_MEMBER_UID);
        const db = context.database();
        const hangoutRef = db.ref(`hangouts/${TEST_HANGOUT_ID}`);
        await assertSucceeds(hangoutRef.remove());
    });

    it('should not allow other group members, aside from the creator, to delete the hangout', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_ADMIN_UID);
        const db = context.database();
        const hangoutRef = db.ref(`hangouts/${TEST_HANGOUT_ID}`);
        await assertFails(hangoutRef.remove());
    });
    
    it('should allow group members to add themselves as an attendee to a hangout', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_MEMBER_UID);
        const db = context.database();
        const hangoutRef = db.ref(`hangouts/${TEST_HANGOUT_ID}/attendees/${TEST_GROUP_MEMBER_UID}`);
        await assertSucceeds(hangoutRef.set(true));
    });

    it('should not allow group members to add other group members as an attendee to a hangout', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_MEMBER_UID);
        const db = context.database();
        const hangoutRef = db.ref(`hangouts/${TEST_HANGOUT_ID}/attendees/${TEST_GROUP_ADMIN_UID}`);
        await assertFails(hangoutRef.set(true));
    });
    
    it('should not allow group members to add others as attendees to a hangout', async () => {
        const context = testEnv.authenticatedContext(TEST_GROUP_ADMIN_UID);
        const db = context.database();
        const hangoutRef = db.ref(`hangouts/${TEST_HANGOUT_ID}/attendees/${TEST_GROUP_MEMBER_UID}`);
        await assertFails(hangoutRef.set(true));
    });

    it('should allow group members to read hangout guests', async () => {
        await testEnv.withSecurityRulesDisabled(async (context: RulesTestContext) => {
            await context.database().ref(`hangouts/${TEST_HANGOUT_ID}/guests/guest-1`).set({
                name: 'Alex',
                createdAt: Date.now(),
            });
        });
        const context = testEnv.authenticatedContext(TEST_GROUP_MEMBER_UID);
        const db = context.database();
        await assertSucceeds(db.ref(`hangouts/${TEST_HANGOUT_ID}/guests`).once('value'));
    });

    it('should not allow unauthenticated users to read a hangout or its guests', async () => {
        const context = testEnv.unauthenticatedContext();
        const db = context.database();
        await assertFails(db.ref(`hangouts/${TEST_HANGOUT_ID}`).once('value'));
        await assertFails(db.ref(`hangouts/${TEST_HANGOUT_ID}/guests`).once('value'));
    });

    it('should not allow clients to write hangout guests', async () => {
        const member = testEnv.authenticatedContext(TEST_GROUP_MEMBER_UID);
        const guest = testEnv.unauthenticatedContext();
        const guestValue = { name: 'Alex', createdAt: Date.now() };
        await assertFails(
            member.database().ref(`hangouts/${TEST_HANGOUT_ID}/guests/guest-1`).set(guestValue)
        );
        await assertFails(
            guest.database().ref(`hangouts/${TEST_HANGOUT_ID}/guests/guest-2`).set(guestValue)
        );
    });
    
});
