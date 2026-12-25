/* eslint-disable require-jsdoc */
import {Database} from "firebase-admin/database";
import {onSchedule} from "firebase-functions/v2/scheduler";
import {defineSecret} from "firebase-functions/params";
import * as logger from "firebase-functions/logger";
import {startOfWeek, subDays, subWeeks} from "date-fns";
import {
  formatInTimeZone,
  fromZonedTime,
  toZonedTime,
} from "date-fns-tz";
import {Resend} from "resend";
import {MEMBER_MILESTONES, SUSTAINING_WINDOW_MS} from "./analytics.js";

const REPORT_TIME_ZONE = "America/Toronto";
const RESEND_API_KEY = defineSecret("RESEND_API_KEY");
const ANALYTICS_EMAIL_TO = defineSecret("ANALYTICS_EMAIL_TO");
const ANALYTICS_EMAIL_FROM = defineSecret("ANALYTICS_EMAIL_FROM");

type UnknownRecord = Record<string, unknown>;

export interface AnalyticsSourceData {
  users: UnknownRecord;
  groups: UnknownRecord;
  hangouts: UnknownRecord;
  activity: UnknownRecord;
}

export interface PeriodMetrics {
  newUsers: number;
  activeUsers: number;
  newGroups: number;
  memberJoins: number;
  newHangouts: number;
  qualifiedHangouts: number;
  qualificationRate: number | null;
  medianHoursToQuorum: number | null;
  p90HoursToQuorum: number | null;
  milestoneTimes: Record<string, {
    count: number;
    medianHours: number | null;
    p90Hours: number | null;
  }>;
  firstHangoutFunnel: {
    groups: number;
    suggested: number;
    qualified: number;
  };
}

export interface WeeklyAnalyticsReport {
  version: number;
  generatedAt: number;
  timeZone: string;
  week: {
    key: string;
    start: number;
    end: number;
  };
  sustaining: {
    eligibleGroups: number;
    convertedGroups: number;
    conversionRate: number | null;
    pendingGroups: number;
  };
  rolling30DayActiveUsers: number;
  current: PeriodMetrics;
  previous: PeriodMetrics;
  changes: Record<string, number | null>;
}

function objectValue(value: unknown): UnknownRecord {
  return value && typeof value === "object" ? value as UnknownRecord : {};
}

function numericValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ?
    value :
    undefined;
}

function timestampValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function inWindow(
  timestamp: number | undefined,
  start: number,
  end: number
): boolean {
  return timestamp !== undefined && timestamp >= start && timestamp < end;
}

export function percentile(
  values: number[],
  proportion: number
): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(proportion * sorted.length) - 1)
  );
  return sorted[index];
}

function hours(milliseconds: number | null): number | null {
  return milliseconds === null ?
    null :
    Math.round((milliseconds / (60 * 60 * 1000)) * 10) / 10;
}

function rate(numerator: number, denominator: number): number | null {
  return denominator === 0 ?
    null :
    Math.round((numerator / denominator) * 1000) / 1000;
}

function countActivity(
  activity: UnknownRecord,
  start: number,
  end: number
): number {
  const users = new Set<string>();
  for (const [date, value] of Object.entries(activity)) {
    const day = Date.parse(`${date}T12:00:00.000Z`);
    if (!inWindow(day, start, end)) {
      continue;
    }
    for (const [userId, active] of Object.entries(objectValue(value))) {
      if (active === true) {
        users.add(userId);
      }
    }
  }
  return users.size;
}

function periodMetrics(
  data: AnalyticsSourceData,
  start: number,
  end: number
): PeriodMetrics {
  const users = Object.values(data.users).map(objectValue);
  const groups = Object.values(data.groups).map(objectValue);
  const hangouts = Object.values(data.hangouts).map(objectValue);
  const newGroups = groups.filter((group) =>
    inWindow(numericValue(group.createdAt), start, end));
  const newHangouts = hangouts.filter((hangout) =>
    inWindow(numericValue(hangout.createdAt), start, end));
  const qualifiedNewHangouts = newHangouts.filter((hangout) =>
    numericValue(hangout.quorumReachedAt) !== undefined);
  const quorumDurations = qualifiedNewHangouts.flatMap((hangout) => {
    const createdAt = numericValue(hangout.createdAt);
    const quorumAt = numericValue(hangout.quorumReachedAt);
    return createdAt !== undefined && quorumAt !== undefined &&
      quorumAt >= createdAt ?
      [quorumAt - createdAt] :
      [];
  });

  const milestoneTimes: PeriodMetrics["milestoneTimes"] = {};
  for (const milestone of MEMBER_MILESTONES) {
    const durations = groups.flatMap((group) => {
      const createdAt = numericValue(group.createdAt);
      const reachedAt = numericValue(
        objectValue(group.memberMilestones)[String(milestone)]
      );
      return createdAt !== undefined && reachedAt !== undefined &&
        reachedAt >= createdAt && inWindow(reachedAt, start, end) ?
        [reachedAt - createdAt] :
        [];
    });
    milestoneTimes[String(milestone)] = {
      count: durations.length,
      medianHours: hours(percentile(durations, 0.5)),
      p90Hours: hours(percentile(durations, 0.9)),
    };
  }

  const memberJoins = groups.reduce((total, group) =>
    total + Object.values(objectValue(group.joins))
      .filter((joinedAt) =>
        inWindow(numericValue(joinedAt), start, end))
      .length, 0);
  const suggested = newGroups.filter((group) =>
    numericValue(group.firstHangoutSuggestedAt) !== undefined).length;
  const qualified = newGroups.filter((group) =>
    numericValue(group.firstQualifiedAt) !== undefined).length;

  return {
    newUsers: users.filter((user) =>
      inWindow(timestampValue(user.createdAt), start, end)).length,
    activeUsers: countActivity(data.activity, start, end),
    newGroups: newGroups.length,
    memberJoins,
    newHangouts: newHangouts.length,
    qualifiedHangouts: qualifiedNewHangouts.length,
    qualificationRate: rate(
      qualifiedNewHangouts.length,
      newHangouts.length
    ),
    medianHoursToQuorum: hours(percentile(quorumDurations, 0.5)),
    p90HoursToQuorum: hours(percentile(quorumDurations, 0.9)),
    milestoneTimes,
    firstHangoutFunnel: {
      groups: newGroups.length,
      suggested,
      qualified,
    },
  };
}

export function previousWeekWindow(now: Date): {
  key: string;
  start: number;
  end: number;
} {
  const zonedNow = toZonedTime(now, REPORT_TIME_ZONE);
  const currentWeekStart = startOfWeek(zonedNow, {weekStartsOn: 1});
  const previousWeekStart = subWeeks(currentWeekStart, 1);
  const start = fromZonedTime(previousWeekStart, REPORT_TIME_ZONE).getTime();
  const end = fromZonedTime(currentWeekStart, REPORT_TIME_ZONE).getTime();
  return {
    key: formatInTimeZone(start, REPORT_TIME_ZONE, "yyyy-MM-dd"),
    start,
    end,
  };
}

function numericChange(current: number, previous: number): number | null {
  if (previous === 0) {
    return current === 0 ? 0 : null;
  }
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

export function buildWeeklyReport(
  data: AnalyticsSourceData,
  now: Date
): WeeklyAnalyticsReport {
  const week = previousWeekWindow(now);
  const previousStart = fromZonedTime(
    subWeeks(toZonedTime(new Date(week.start), REPORT_TIME_ZONE), 1),
    REPORT_TIME_ZONE
  ).getTime();
  const current = periodMetrics(data, week.start, week.end);
  const previous = periodMetrics(data, previousStart, week.start);
  const groups = Object.values(data.groups).map(objectValue);
  const maturityCutoff = week.end - SUSTAINING_WINDOW_MS;
  const eligible = groups.filter((group) => {
    const first = numericValue(group.firstQualifiedAt);
    return first !== undefined && first <= maturityCutoff;
  });
  const converted = eligible.filter((group) =>
    group.sustainedWithin30Days === true);
  const pending = groups.filter((group) => {
    const first = numericValue(group.firstQualifiedAt);
    return first !== undefined && first > maturityCutoff && first < week.end;
  });
  const rollingStart = subDays(new Date(week.end), 30).getTime();

  return {
    version: 1,
    generatedAt: now.getTime(),
    timeZone: REPORT_TIME_ZONE,
    week,
    sustaining: {
      eligibleGroups: eligible.length,
      convertedGroups: converted.length,
      conversionRate: rate(converted.length, eligible.length),
      pendingGroups: pending.length,
    },
    rolling30DayActiveUsers: countActivity(
      data.activity,
      rollingStart,
      week.end
    ),
    current,
    previous,
    changes: {
      newUsers: numericChange(current.newUsers, previous.newUsers),
      activeUsers: numericChange(current.activeUsers, previous.activeUsers),
      newGroups: numericChange(current.newGroups, previous.newGroups),
      newHangouts: numericChange(
        current.newHangouts,
        previous.newHangouts
      ),
      qualifiedHangouts: numericChange(
        current.qualifiedHangouts,
        previous.qualifiedHangouts
      ),
    },
  };
}

function formatRate(value: number | null): string {
  return value === null ? "n/a" : `${Math.round(value * 1000) / 10}%`;
}

function formatHours(value: number | null): string {
  return value === null ? "n/a" : `${value}h`;
}

function formatChange(value: number | null): string {
  if (value === null) {
    return "new";
  }
  return `${value >= 0 ? "+" : ""}${value}%`;
}

export function renderTextReport(report: WeeklyAnalyticsReport): string {
  const metrics = report.current;
  const sustaining = report.sustaining;
  const milestones = MEMBER_MILESTONES.map((milestone) => {
    const value = metrics.milestoneTimes[String(milestone)];
    return `  ${milestone} members: ${value.count} reached, ` +
      `typical time ${formatHours(value.medianHours)}, ` +
      `90% reached within ${formatHours(value.p90Hours)}`;
  }).join("\n");

  return [
    `Chill weekly analytics — week of ${report.week.key}`,
    "",
    "Sustaining friendships",
    `  ${sustaining.convertedGroups}/${sustaining.eligibleGroups} eligible ` +
      "groups had a second quorum-qualified hangout within 30 days of " +
      "their first " +
      `(${formatRate(sustaining.conversionRate)})`,
    `  ${sustaining.pendingGroups} groups are still inside the 30-day window`,
    "",
    "Overview",
    `  New users: ${metrics.newUsers} ` +
      `(${formatChange(report.changes.newUsers)})`,
    `  Weekly active users: ${metrics.activeUsers} ` +
      `(${formatChange(report.changes.activeUsers)})`,
    `  Rolling 30-day active users: ${report.rolling30DayActiveUsers}`,
    `  New groups: ${metrics.newGroups} ` +
      `(${formatChange(report.changes.newGroups)})`,
    `  Member joins: ${metrics.memberJoins}`,
    "",
    "Hangouts",
    `  Suggested: ${metrics.newHangouts}`,
    `  Quorum-qualified: ${metrics.qualifiedHangouts} ` +
      `(${formatRate(metrics.qualificationRate)})`,
    "  Time to quorum: typical time " +
      `${formatHours(metrics.medianHoursToQuorum)}, ` +
      `90% reached within ${formatHours(metrics.p90HoursToQuorum)}`,
    `  First-hangout funnel: ${metrics.firstHangoutFunnel.groups} groups, ` +
      `${metrics.firstHangoutFunnel.suggested} suggested, ` +
      `${metrics.firstHangoutFunnel.qualified} qualified`,
    "",
    "How quickly groups reach membership milestones",
    milestones,
  ].join("\n");
}

function escapeHtml(value: string): string {
  return value
    .split("&").join("&amp;")
    .split("<").join("&lt;")
    .split(">").join("&gt;");
}

export function renderHtmlReport(report: WeeklyAnalyticsReport): string {
  const lines = renderTextReport(report).split("\n");
  return [
    "<!doctype html><html><body>",
    "<div style=\"font-family:system-ui,sans-serif;max-width:680px;" +
      "margin:auto;line-height:1.5\">",
    ...lines.map((line) => line === "" ?
      "<br>" :
      `<div>${escapeHtml(line).replace(/^ {2}/, "&nbsp;&nbsp;")}</div>`),
    "</div></body></html>",
  ].join("");
}

async function loadAnalyticsData(
  database: Database
): Promise<AnalyticsSourceData> {
  const [users, groups, hangouts, activity] = await Promise.all([
    database.ref("users").once("value"),
    database.ref("analytics/groups").once("value"),
    database.ref("analytics/hangouts").once("value"),
    database.ref("analytics/activity").once("value"),
  ]);
  return {
    users: objectValue(users.val()),
    groups: objectValue(groups.val()),
    hangouts: objectValue(hangouts.val()),
    activity: objectValue(activity.val()),
  };
}

export function createWeeklyAnalyticsReport(database: Database) {
  return onSchedule(
    {
      schedule: "0 9 * * 1",
      timeZone: REPORT_TIME_ZONE,
      secrets: [
        RESEND_API_KEY,
        ANALYTICS_EMAIL_TO,
        ANALYTICS_EMAIL_FROM,
      ],
      retryCount: 3,
    },
    async () => {
      const window = previousWeekWindow(new Date());
      const reportRef = database.ref(
        `analytics/weeklyReports/${window.key}`
      );
      const existing = objectValue((await reportRef.once("value")).val());
      if (objectValue(existing.delivery).status === "sent") {
        logger.info("Weekly analytics report already sent", {
          week: window.key,
        });
        return;
      }

      const data = await loadAnalyticsData(database);
      const report = buildWeeklyReport(data, new Date());
      await reportRef.set({
        report,
        delivery: {status: "pending", updatedAt: Date.now()},
      });

      try {
        const resend = new Resend(RESEND_API_KEY.value());
        const result = await resend.emails.send(
          {
            from: ANALYTICS_EMAIL_FROM.value(),
            to: ANALYTICS_EMAIL_TO.value()
              .split(",")
              .map((address) => address.trim())
              .filter(Boolean),
            subject: `Chill weekly analytics — ${report.week.key}`,
            text: renderTextReport(report),
            html: renderHtmlReport(report),
          },
          {idempotencyKey: `chill-weekly-analytics-${report.week.key}`}
        );
        if (result.error) {
          throw new Error(result.error.message);
        }
        await reportRef.child("delivery").set({
          status: "sent",
          messageId: result.data?.id ?? null,
          updatedAt: Date.now(),
        });
      } catch (error) {
        await reportRef.child("delivery").set({
          status: "failed",
          error: error instanceof Error ? error.message : String(error),
          updatedAt: Date.now(),
        });
        throw error;
      }
    }
  );
}
