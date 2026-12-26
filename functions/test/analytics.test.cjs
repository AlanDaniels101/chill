const assert = require("node:assert/strict");
const test = require("node:test");

const {
  SUSTAINING_WINDOW_MS,
  deriveQualificationState,
  hangoutGoingCount,
  hangoutHasReachedQuorum,
  hasReachedQuorum,
} = require("../lib/analytics.js");
const {
  buildWeeklyReport,
  percentile,
  previousWeekWindow,
  renderHtmlReport,
  renderTextReport,
} = require("../lib/weekly-report.js");
const {
  timestampFromPushId,
} = require("../lib/scripts/backfill-analytics.js");

const PUSH_ALPHABET =
  "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";

function pushPrefix(timestamp) {
  const characters = Array(8);
  for (let index = 7; index >= 0; index -= 1) {
    characters[index] = PUSH_ALPHABET[timestamp % 64];
    timestamp = Math.floor(timestamp / 64);
  }
  return characters.join("") + "abcdefghijkl";
}

test("quorum ignores false attendees and respects the minimum", () => {
  assert.equal(hasReachedQuorum({a: true, b: false, c: true}, 2), true);
  assert.equal(hasReachedQuorum({a: true, b: false}, 2), false);
});

test("hangout quorum counts guests with members", () => {
  const hangout = {
    attendees: {sam: true},
    guests: {g1: {name: "Alex", createdAt: 1}},
  };
  assert.equal(hangoutGoingCount(hangout), 2);
  assert.equal(hangoutHasReachedQuorum(hangout, 2), true);
});

test("qualification is deterministic and includes the 30-day boundary", () => {
  const first = Date.UTC(2026, 0, 1);
  const result = deriveQualificationState({
    later: first + SUSTAINING_WINDOW_MS,
    first,
    ignored: "not-a-timestamp",
  });
  assert.equal(result.firstQualifiedHangoutId, "first");
  assert.equal(result.secondQualifiedHangoutId, "later");
  assert.equal(result.sustainedWithin30Days, true);

  const outside = deriveQualificationState({
    first,
    later: first + SUSTAINING_WINDOW_MS + 1,
  });
  assert.equal(outside.sustainedWithin30Days, false);
});

test("percentiles use nearest-rank behavior", () => {
  assert.equal(percentile([], 0.5), null);
  assert.equal(percentile([40, 10, 30, 20], 0.5), 20);
  assert.equal(percentile([40, 10, 30, 20], 0.9), 40);
});

test("the report uses the prior Monday through Sunday in Toronto", () => {
  const window = previousWeekWindow(new Date("2026-01-12T14:00:00.000Z"));
  assert.equal(window.key, "2026-01-05");
  assert.equal(
    new Date(window.start).toISOString(),
    "2026-01-05T05:00:00.000Z"
  );
  assert.equal(
    new Date(window.end).toISOString(),
    "2026-01-12T05:00:00.000Z"
  );
});

test("the report week follows daylight-saving boundaries", () => {
  const window = previousWeekWindow(new Date("2026-03-09T13:00:00.000Z"));
  assert.equal(new Date(window.start).toISOString(), "2026-03-02T05:00:00.000Z");
  assert.equal(new Date(window.end).toISOString(), "2026-03-09T04:00:00.000Z");
});

test("the weekly report separates eligible and pending sustaining cohorts", () => {
  const now = new Date("2026-01-12T14:00:00.000Z");
  const firstEligible = Date.parse("2025-12-01T12:00:00.000Z");
  const created = Date.parse("2026-01-06T12:00:00.000Z");
  const quorum = Date.parse("2026-01-07T12:00:00.000Z");
  const report = buildWeeklyReport({
    users: {
      user1: {createdAt: "2026-01-06T12:00:00.000Z"},
    },
    groups: {
      converted: {
        createdAt: firstEligible,
        firstQualifiedAt: firstEligible,
        secondQualifiedAt: firstEligible + SUSTAINING_WINDOW_MS,
        sustainedWithin30Days: true,
      },
      pending: {
        createdAt: Date.parse("2025-12-20T12:00:00.000Z"),
        firstQualifiedAt: Date.parse("2025-12-20T12:00:00.000Z"),
      },
      weekly: {
        createdAt: created,
        joins: {user1: created, user2: quorum},
        memberMilestones: {"2": quorum},
        firstHangoutSuggestedAt: created,
        firstQualifiedAt: quorum,
      },
    },
    hangouts: {
      weekly: {
        createdAt: created,
        quorumReachedAt: quorum,
      },
    },
    activity: {
      "2026-01-07": {user1: true},
    },
  }, now);

  assert.equal(report.sustaining.eligibleGroups, 1);
  assert.equal(report.sustaining.convertedGroups, 1);
  assert.equal(report.sustaining.pendingGroups, 2);
  assert.equal(report.current.newUsers, 1);
  assert.equal(report.current.activeUsers, 1);
  assert.equal(report.current.newGroups, 1);
  assert.equal(report.current.newHangouts, 1);
  assert.equal(report.current.qualifiedHangouts, 1);
  assert.match(renderTextReport(report), /Sustaining friendships/);
  assert.match(renderHtmlReport(report), /<!doctype html>/);
});

test("legacy Firebase push IDs provide an inferred creation time", () => {
  const timestamp = Date.UTC(2024, 5, 1, 12);
  assert.equal(timestampFromPushId(pushPrefix(timestamp)), timestamp);
  assert.equal(timestampFromPushId("invalid"), undefined);
});
