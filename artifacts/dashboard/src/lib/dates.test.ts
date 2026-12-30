import assert from "node:assert/strict"
import test from "node:test"
import { atWords, clock, dateTime, day, dayWords, fromWords, longDay, sinceDay, sinceWords, when } from "./dates"

const SOS = "2026-12-28T10:05:09.000Z"

test("a day and a time look the same everywhere, in Manila time and with normal blanks", () => {
  assert.equal(dateTime(SOS), "28 Dec 2026, 6:05 PM")
  assert.equal(day(SOS), "28 Dec 2026")
  assert.equal(clock(SOS), "6:05 PM")
  assert.equal(dateTime(new Date(SOS)), "28 Dec 2026, 6:05 PM")
  assert.equal(dateTime(Date.parse(SOS)), "28 Dec 2026, 6:05 PM")
  assert.doesNotMatch(dateTime(SOS), /[^\x20-\x7e]/)
})

test("midnight, noon and the new year are counted in Manila", () => {
  assert.equal(dateTime("2026-12-31T15:59:59Z"), "31 Dec 2026, 11:59 PM")
  assert.equal(dateTime("2026-12-31T16:00:00Z"), "1 Jan 2027, 12:00 AM")
  assert.equal(clock("2026-12-28T04:00:00Z"), "12:00 PM")
})

test("today and yesterday change at midnight in Manila, not in Greenwich", () => {
  const now = new Date("2026-12-28T16:30:00Z") // 29 Dec, 12:30 AM in Manila
  assert.equal(when(SOS, now), "Yesterday, 6:05 PM")
  assert.equal(when("2026-12-28T16:10:00Z", now), "Today, 12:10 AM")
  assert.equal(when("2026-12-27T10:05:00Z", now), "27 Dec 2026, 6:05 PM")
  assert.equal(when("2026-12-31T10:00:00Z", new Date("2027-01-01T02:00:00Z")), "Yesterday, 6:00 PM")
})

test("the day of today is written out, with the weekday of Manila", () => {
  assert.equal(longDay("2026-12-28T10:05:09Z"), "Monday, 28 December 2026")
  assert.equal(longDay("2026-12-31T15:59:59Z"), "Thursday, 31 December 2026")
  assert.equal(longDay("2026-12-31T16:00:00Z"), "Friday, 1 January 2027")
})

test("inside a sentence a day has no year, unless it is more than half a year away", () => {
  const now = new Date("2026-12-28T06:00:00Z")
  assert.equal(dayWords("2026-12-22T01:00:00Z", now), "22 December")
  assert.equal(dayWords("2027-01-21T01:00:00Z", now), "21 January")
  assert.equal(dayWords("2026-12-22T01:00:00Z", new Date("2027-01-05T06:00:00Z")), "22 December")
  assert.equal(dayWords("2026-05-02T01:00:00Z", now), "2 May 2026")
  assert.equal(dayWords("2025-12-22T01:00:00Z", now), "22 December 2025")
})

test("\"from today\" and \"since yesterday\" change at midnight in Manila", () => {
  const now = new Date("2026-12-28T06:00:00Z") // 2:00 PM
  assert.equal(fromWords("2026-12-28T01:07:00Z", now), "today, 9:07 AM")
  assert.equal(fromWords("2026-12-27T15:59:00Z", now), "yesterday, 11:59 PM")
  assert.equal(fromWords("2026-12-26T15:59:00Z", now), "26 December")
  assert.equal(sinceWords("2026-12-28T02:45:00Z", now), "10:45 AM")
  assert.equal(sinceWords("2026-12-27T16:00:00Z", now), "12:00 AM")
  assert.equal(sinceWords("2026-12-27T15:59:00Z", now), "yesterday, 11:59 PM")
  assert.equal(sinceWords("2026-12-22T02:45:00Z", now), "22 December")
  // What waits for days needs no time, only when it came today.
  assert.equal(sinceDay("2026-12-28T02:45:00Z", now), "10:45 AM")
  assert.equal(sinceDay("2026-12-27T15:59:00Z", now), "27 December")
  assert.equal(atWords("2026-12-28T02:45:00Z", now), "at 10:45 AM")
  assert.equal(atWords("2026-12-27T15:59:00Z", now), "yesterday at 11:59 PM")
  assert.equal(atWords("2026-12-22T02:45:00Z", now), "on 22 December at 10:45 AM")
  // The same moment, read a minute before and after midnight.
  assert.equal(fromWords("2026-12-28T01:07:00Z", new Date("2026-12-28T15:59:00Z")), "today, 9:07 AM")
  assert.equal(fromWords("2026-12-28T01:07:00Z", new Date("2026-12-28T16:00:00Z")), "yesterday, 9:07 AM")
})

test("nothing, or no date, is an empty text", () => {
  const now = new Date(SOS)
  for (const value of [null, undefined, "", "soon"]) {
    assert.deepEqual([dateTime(value), day(value), clock(value), when(value)], ["", "", "", ""])
    assert.deepEqual([longDay(value), ...[dayWords, fromWords, sinceWords, sinceDay, atWords].map((words) => words(value, now))], ["", "", "", "", "", ""])
  }
})
