import assert from "node:assert/strict";
import test from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { tripsTable } from "@workspace/db";
import {
  MANILA_TIME_ZONE,
  addDays,
  manilaDate,
  manilaDateRange,
  manilaDayRange,
  manilaDaySql,
  manilaMonthRange,
  manilaWeekRange,
  parseManilaRange,
} from "./manila-time";

const iso = (d: Date) => d.toISOString();

test("the Manila day changes at 16:00Z", () => {
  assert.equal(manilaDate(new Date("2026-12-15T15:59:59.999Z")), "2026-12-15");
  assert.equal(manilaDate(new Date("2026-12-15T16:00:00.000Z")), "2026-12-16");
  assert.equal(manilaDate(new Date("2026-12-31T16:00:00.000Z")), "2027-01-01");
});

test("a Manila day runs from 16:00Z the day before to 16:00Z, end exclusive", () => {
  const day = manilaDayRange("2026-12-16");
  assert.equal(iso(day.start), "2026-12-15T16:00:00.000Z");
  assert.equal(iso(day.endExclusive), "2026-12-16T16:00:00.000Z");
  assert.equal(day.startDate, "2026-12-16");
  assert.equal(day.endDate, "2026-12-16");
  // The last millisecond before 16:00Z is inside; 16:00Z is the next day.
  assert.equal(manilaDate(new Date(day.endExclusive.getTime() - 1)), "2026-12-16");
  assert.equal(manilaDate(day.endExclusive), "2026-12-17");
});

test("weeks run Monday to Sunday", () => {
  // 2026-12-15 is a Tuesday, 2026-12-20 a Sunday, 2026-12-21 a Monday.
  for (const date of ["2026-12-14", "2026-12-15", "2026-12-20"]) {
    const week = manilaWeekRange(date);
    assert.equal(week.startDate, "2026-12-14", date);
    assert.equal(week.endDate, "2026-12-20", date);
    assert.equal(iso(week.start), "2026-12-13T16:00:00.000Z", date);
    assert.equal(iso(week.endExclusive), "2026-12-20T16:00:00.000Z", date);
  }
  assert.equal(manilaWeekRange("2026-12-21").startDate, "2026-12-21");
  // A week that crosses the new year.
  const newYear = manilaWeekRange("2027-01-03");
  assert.equal(newYear.startDate, "2026-12-28");
  assert.equal(newYear.endDate, "2027-01-03");
});

test("months end on their real last day, leap years included", () => {
  const dec = manilaMonthRange("2026-12-15");
  assert.equal(dec.startDate, "2026-12-01");
  assert.equal(dec.endDate, "2026-12-31");
  assert.equal(iso(dec.start), "2026-11-30T16:00:00.000Z");
  assert.equal(iso(dec.endExclusive), "2026-12-31T16:00:00.000Z");
  assert.equal(manilaMonthRange("2026-12-31").endDate, "2026-12-31");
  assert.equal(manilaMonthRange("2027-02-10").endDate, "2027-02-28");
  assert.equal(manilaMonthRange("2028-02-01").endDate, "2028-02-29");
  assert.equal(manilaMonthRange("2026-04-30").endDate, "2026-04-30");
});

test("a date range covers whole Manila days, 366 of them in a leap year", () => {
  const year = manilaDateRange("2028-01-01", "2028-12-31");
  assert.equal(iso(year.start), "2027-12-31T16:00:00.000Z");
  assert.equal(iso(year.endExclusive), "2028-12-31T16:00:00.000Z");
  assert.equal((year.endExclusive.getTime() - year.start.getTime()) / 86_400_000, 366);
  // Same result as the old analytics reportingRange for one day.
  const one = manilaDateRange("2026-12-15", "2026-12-15");
  assert.deepEqual(one, manilaDayRange("2026-12-15"));
});

test("calendar day arithmetic crosses month and year ends", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
});

test("invalid dates are rejected rather than silently shifted", () => {
  assert.throws(() => manilaDayRange("2026-02-30"));
  assert.throws(() => manilaWeekRange("2026-13-01"));
  assert.throws(() => manilaMonthRange("not a date"));
  assert.throws(() => manilaDateRange("2026-12-15", "2026/12/16"));
});

test("parseManilaRange accepts inclusive Manila days up to today", () => {
  // 23:30 Manila on 2027-03-10.
  const now = new Date("2027-03-10T15:30:00Z");
  const ok = parseManilaRange("2027-03-01", "2027-03-10", { now });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.range.startDate, "2027-03-01");
    assert.equal(ok.range.endDate, "2027-03-10");
    assert.equal(iso(ok.range.start), "2027-02-28T16:00:00.000Z");
    assert.equal(iso(ok.range.endExclusive), "2027-03-10T16:00:00.000Z");
  }
  assert.equal(parseManilaRange("2027-03-10", "2027-03-10", { now }).ok, true);
});

test("parseManilaRange rejects a missing, malformed, reversed, future or too-long range", () => {
  const now = new Date("2027-03-10T15:30:00Z");
  assert.equal(parseManilaRange(undefined, "2027-03-10", { now }).ok, false);
  assert.equal(parseManilaRange("2027-02-30", "2027-03-10", { now }).ok, false);
  assert.equal(parseManilaRange(["2027-03-01"], "2027-03-10", { now }).ok, false);
  assert.equal(parseManilaRange("2027-03-05", "2027-03-04", { now }).ok, false);
  // 16:00Z on 03-10 is already 03-11 in Manila, so 03-11 becomes allowed.
  assert.equal(parseManilaRange("2027-03-01", "2027-03-11", { now }).ok, false);
  assert.equal(parseManilaRange("2027-03-01", "2027-03-11", { now: new Date("2027-03-10T16:00:00Z") }).ok, true);
  assert.equal(parseManilaRange("2027-03-01", "2027-03-11", { now, allowFuture: true }).ok, true);
  // 366 days is the most: 2028 is a leap year with exactly 366.
  const late = new Date("2029-06-01T00:00:00Z");
  assert.equal(parseManilaRange("2028-01-01", "2028-12-31", { now: late }).ok, true);
  assert.equal(parseManilaRange("2027-12-31", "2028-12-31", { now: late }).ok, false);
  assert.equal(parseManilaRange("2028-01-01", "2028-01-10", { now: late, maxDays: 9 }).ok, false);
});

test("the SQL Manila day is a literal, so SELECT and GROUP BY render identically", () => {
  const dialect = new PgDialect();
  const first = dialect.sqlToQuery(manilaDaySql(tripsTable.createdAt));
  const second = dialect.sqlToQuery(manilaDaySql(tripsTable.createdAt));
  assert.equal(first.sql, second.sql);
  assert.deepEqual(first.params, []);
  assert.match(first.sql, /at time zone 'Asia\/Manila'\)::date$/i);
  assert.equal(MANILA_TIME_ZONE, "Asia/Manila");
});
