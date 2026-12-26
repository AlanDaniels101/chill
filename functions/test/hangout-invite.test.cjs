const assert = require("node:assert/strict");
const test = require("node:test");

const {
  goingCount,
  hangoutHasEnded,
  namesAreVisible,
  normalizeGuestName,
} = require("../lib/hangout-invite.js");
const {
  hangoutGoingCount,
  hangoutHasReachedQuorum,
} = require("../lib/analytics.js");

test("guest names are trimmed and rejected when empty", () => {
  assert.equal(normalizeGuestName("  Alex  Chen "), "Alex Chen");
  assert.throws(() => normalizeGuestName("   "), /Enter your name/);
  assert.throws(() => normalizeGuestName(12), /Enter your name/);
});

test("going count includes members and guests", () => {
  const hangout = {
    attendees: {sam: true, left: false},
    guests: {g1: {name: "Alex", createdAt: 1}},
  };
  assert.equal(goingCount(hangout), 2);
  assert.equal(hangoutGoingCount(hangout), 2);
  assert.equal(hangoutHasReachedQuorum(hangout, 2), true);
});

test("anonymous names stay hidden until guests complete the minimum", () => {
  const hangout = {
    createdAnonymously: true,
    minAttendees: 2,
    attendees: {sam: true},
    guests: {},
  };
  assert.equal(namesAreVisible(hangout), false);
  hangout.guests = {g1: {name: "Alex", createdAt: 1}};
  assert.equal(namesAreVisible(hangout), true);
});

test("a hangout ends after its start time plus duration", () => {
  const start = Date.UTC(2026, 11, 27, 0, 0, 0);
  assert.equal(
    hangoutHasEnded({time: start, durationMinutes: 60}, start + 30 * 60 * 1000),
    false
  );
  assert.equal(
    hangoutHasEnded({time: start, durationMinutes: 60}, start + 60 * 60 * 1000),
    true
  );
  assert.equal(hangoutHasEnded({datetimePollInProgress: true}, start), false);
});
