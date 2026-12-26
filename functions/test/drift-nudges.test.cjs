const assert = require("node:assert/strict");
const test = require("node:test");

const {
  DRIFT_THRESHOLD_MS,
  ROTATION_WAIT_MS,
  driftBody,
  driftStateAfterFailedPush,
  evaluateDrift,
  isPushEligible,
  sortRotationCandidates,
} = require("../lib/drift-nudges.js");

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 25, 16);

test("drift starts after six weeks and counts only true attendees", () => {
  const createdAt = NOW - DRIFT_THRESHOLD_MS;
  const group = {
    createdAt,
    members: {a: true, b: true},
  };
  const failedHangout = {
    time: NOW - 7 * DAY,
    minAttendees: 2,
    attendees: {a: true, b: false},
  };
  const result = evaluateDrift(group, [failedHangout], NOW);

  assert.equal(result.eligible, true);
  assert.equal(result.neverHungOut, true);
  assert.equal(result.weeksSince, 6);
  assert.equal(result.cycleKey, String(createdAt));
});

test("a future hangout or active poll suppresses drift", () => {
  const group = {
    createdAt: NOW - DRIFT_THRESHOLD_MS - DAY,
    members: {a: true, b: true},
  };
  assert.equal(evaluateDrift(
    group,
    [{time: NOW + DAY}],
    NOW
  ).eligible, false);
  assert.equal(evaluateDrift(
    group,
    [{datetimePollInProgress: true}],
    NOW
  ).eligible, false);
});

test("the latest past quorum hangout is the drift baseline", () => {
  const lastHangout = NOW - DRIFT_THRESHOLD_MS;
  const result = evaluateDrift({
    createdAt: NOW - 365 * DAY,
    members: {a: true, b: true},
  }, [{
    time: lastHangout,
    minAttendees: 2,
    attendees: {a: true, b: true},
  }], NOW);

  assert.equal(result.eligible, true);
  assert.equal(result.neverHungOut, false);
  assert.equal(result.cycleKey, String(lastHangout));
  assert.match(driftBody("Book Club", result), /hasn't hung out in 6 weeks/);
});

test("rotation puts never-organizers then least-recent organizers first", () => {
  const sorted = sortRotationCandidates([
    {userId: "recent", lastOrganizedAt: NOW - DAY},
    {userId: "never-b", lastOrganizedAt: null},
    {userId: "old", lastOrganizedAt: NOW - 30 * DAY},
    {userId: "never-a", lastOrganizedAt: null},
  ]);
  assert.deepEqual(
    sorted.map(candidate => candidate.userId),
    ["never-a", "never-b", "old", "recent"]
  );
  assert.equal(ROTATION_WAIT_MS, 3 * DAY);
});

test("push eligibility requires an explicit group preference and token", () => {
  assert.equal(isPushEligible({fcmToken: "token"}, "group"), false);
  assert.equal(isPushEligible({
    fcmToken: "token",
    notificationPreferences: {group: false},
  }, "group"), false);
  assert.equal(isPushEligible({
    fcmToken: "token",
    notificationPreferences: {group: true},
  }, "group"), true);
});

test("a failed push skips that member without advancing the rotation timer", () => {
  const previous = {
    cycleKey: "cycle",
    lastPushAt: NOW - 4 * DAY,
    pushCount: 1,
    pushedUserIds: {a: true},
  };
  assert.deepEqual(
    driftStateAfterFailedPush(previous, true, "cycle", "b"),
    {...previous, pushedUserIds: {a: true, b: true}}
  );
  assert.deepEqual(
    driftStateAfterFailedPush(previous, false, "new-cycle", "b"),
    {cycleKey: "new-cycle", pushedUserIds: {b: true}}
  );
});

test("never-hung-out copy stays invitational", () => {
  const result = {
    eligible: true,
    cycleKey: "created",
    weeksSince: 8,
    neverHungOut: true,
  };
  assert.equal(
    driftBody("Neighbors", result),
    "Your Neighbors group hasn't gotten together yet. " +
      "Suggest something low-key?"
  );
});
