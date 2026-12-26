/* eslint-disable require-jsdoc */
import {Database} from "firebase-admin/database";
import {HttpsError, onCall} from "firebase-functions/v2/https";

const DEFAULT_MIN_ATTENDEES = 2;
const DEFAULT_MAX_ATTENDEES = 8;
const DEFAULT_DURATION_MINUTES = 120;
const MAX_GUEST_NAME_LENGTH = 40;

type UnknownRecord = Record<string, unknown>;

export interface HangoutInvitePerson {
  name: string;
}

export interface HangoutInvite {
  id: string;
  name: string;
  info: string | null;
  location: string | null;
  time: number | null;
  durationMinutes: number | null;
  groupName: string;
  minAttendees: number;
  maxAttendees: number;
  goingCount: number;
  namesVisible: boolean;
  people: HangoutInvitePerson[];
}

function objectValue(value: unknown): UnknownRecord {
  return value && typeof value === "object" ? value as UnknownRecord : {};
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function normalizeGuestName(value: unknown): string {
  if (typeof value !== "string") {
    throw new HttpsError("invalid-argument", "Enter your name to join this hangout.");
  }
  const name = value.trim().replace(/\s+/g, " ");
  if (!name) {
    throw new HttpsError("invalid-argument", "Enter your name to join this hangout.");
  }
  if (name.length > MAX_GUEST_NAME_LENGTH) {
    throw new HttpsError(
      "invalid-argument",
      `Names can be at most ${MAX_GUEST_NAME_LENGTH} characters.`
    );
  }
  return name;
}

export function activeAttendeeIds(attendees: unknown): string[] {
  return Object.entries(objectValue(attendees))
    .filter((entry) => entry[1] === true)
    .map((entry) => entry[0]);
}

export function guestEntries(guests: unknown): Array<{id: string; name: string}> {
  return Object.entries(objectValue(guests)).flatMap(([id, value]) => {
    const guest = objectValue(value);
    return typeof guest.name === "string" && guest.name.trim() ?
      [{id, name: guest.name.trim()}] :
      [];
  });
}

export function goingCount(hangout: unknown): number {
  const value = objectValue(hangout);
  return activeAttendeeIds(value.attendees).length + guestEntries(value.guests).length;
}

export function hangoutHasEnded(hangout: unknown, now = Date.now()): boolean {
  const value = objectValue(hangout);
  const time = numberValue(value.time);
  if (time === null) {
    return false;
  }
  const duration = numberValue(value.durationMinutes) ?? DEFAULT_DURATION_MINUTES;
  return time + duration * 60 * 1000 <= now;
}

export function namesAreVisible(hangout: unknown): boolean {
  const value = objectValue(hangout);
  if (value.createdAnonymously !== true) {
    return true;
  }
  const minimum = numberValue(value.minAttendees) ?? DEFAULT_MIN_ATTENDEES;
  return goingCount(value) >= minimum;
}

async function loadHangout(
  database: Database,
  hangoutId: string
): Promise<UnknownRecord> {
  if (!hangoutId.trim()) {
    throw new HttpsError("invalid-argument", "hangoutId is required.");
  }
  const snapshot = await database.ref(`hangouts/${hangoutId}`).once("value");
  if (!snapshot.exists()) {
    throw new HttpsError("not-found", "This hangout could not be found.");
  }
  return objectValue(snapshot.val());
}

async function memberNames(
  database: Database,
  attendeeIds: string[]
): Promise<string[]> {
  const names = await Promise.all(attendeeIds.map(async (userId) => {
    const snapshot = await database.ref(`users/${userId}/name`).once("value");
    return typeof snapshot.val() === "string" && snapshot.val().trim() ?
      snapshot.val().trim() :
      "Unknown User";
  }));
  return names;
}

export async function buildHangoutInvite(
  database: Database,
  hangoutId: string
): Promise<HangoutInvite> {
  const hangout = await loadHangout(database, hangoutId);
  const groupId = stringValue(hangout.group);
  if (!groupId) {
    throw new HttpsError("failed-precondition", "This hangout is missing a group.");
  }
  const groupSnapshot = await database.ref(`groups/${groupId}/name`).once("value");
  const going = goingCount(hangout);
  const visible = namesAreVisible(hangout);
  const people = visible ?
    [
      ...(await memberNames(database, activeAttendeeIds(hangout.attendees)))
        .map((name) => ({name})),
      ...guestEntries(hangout.guests).map((guest) => ({name: guest.name})),
    ] :
    [];

  return {
    id: hangoutId,
    name: stringValue(hangout.name) ?? "Hangout",
    info: stringValue(hangout.info),
    location: stringValue(hangout.location),
    time: numberValue(hangout.time),
    durationMinutes: numberValue(hangout.durationMinutes),
    groupName: stringValue(groupSnapshot.val()) ?? "a group",
    minAttendees: numberValue(hangout.minAttendees) ?? DEFAULT_MIN_ATTENDEES,
    maxAttendees: numberValue(hangout.maxAttendees) ?? DEFAULT_MAX_ATTENDEES,
    goingCount: going,
    namesVisible: visible,
    people,
  };
}

export async function addHangoutGuest(
  database: Database,
  hangoutId: string,
  rawName: unknown,
  now = Date.now()
): Promise<{guestId: string; invite: HangoutInvite}> {
  const name = normalizeGuestName(rawName);
  const hangout = await loadHangout(database, hangoutId);
  if (hangoutHasEnded(hangout, now)) {
    throw new HttpsError("failed-precondition", "This hangout has already ended.");
  }
  const maxAttendees = numberValue(hangout.maxAttendees) ?? DEFAULT_MAX_ATTENDEES;
  if (goingCount(hangout) >= maxAttendees) {
    throw new HttpsError("failed-precondition", "This hangout is full.");
  }

  const guestRef = database.ref(`hangouts/${hangoutId}/guests`).push();
  const guestId = guestRef.key;
  if (!guestId) {
    throw new HttpsError("internal", "Could not save this RSVP. Please try again.");
  }
  await guestRef.set({name, createdAt: now});
  return {
    guestId,
    invite: await buildHangoutInvite(database, hangoutId),
  };
}

export function createHangoutInviteFunctions(database: Database) {
  const getHangoutInvite = onCall(
    {enforceAppCheck: false, cors: true},
    async (request) => {
      const hangoutId = typeof request.data?.hangoutId === "string" ?
        request.data.hangoutId :
        "";
      return buildHangoutInvite(database, hangoutId);
    }
  );

  const rsvpHangoutGuest = onCall(
    {enforceAppCheck: false, cors: true},
    async (request) => {
      const hangoutId = typeof request.data?.hangoutId === "string" ?
        request.data.hangoutId :
        "";
      return addHangoutGuest(database, hangoutId, request.data?.name);
    }
  );

  return {getHangoutInvite, rsvpHangoutGuest};
}
