import assert from "node:assert/strict";
import { test } from "node:test";
import { mailAllowance, officeLinksPerDay, ordinaryEmailsPerDay } from "./mail-allowance";

test("100 emails of the day are kept for an SOS, of a small mail account the half; without SMTP_DAILY_LIMIT a day has 300", () => {
  for (const [value, left] of [["300", 200], ["1000", 900], [" 500 ", 400], ["200", 100], ["101", 50], ["100", 50], ["1", 0]] as const) assert.equal(ordinaryEmailsPerDay(value), left, value);
  for (const value of [undefined, "", "  ", "0", "-500", "250.5", "many", "Infinity"]) assert.equal(ordinaryEmailsPerDay(value), 200, value);
});

test("links for office accounts take only a small part of what is kept for an SOS, also of a small mail account", () => {
  for (const [value, links] of [[undefined, 20], ["300", 20], ["200", 20], ["100", 10], ["50", 5], ["4", 1], ["1", 0]] as const) assert.equal(officeLinksPerDay(value), links, value);
});

test("when the emails are used up, the next one goes out when the oldest is 24 hours old", () => {
  const day = mailAllowance(3);
  const at = (hour: number) => day.mayGoOut(hour * 60 * 60 * 1000);
  assert.deepEqual([0, 10, 20].map(at), [true, true, true]);
  assert.deepEqual([20, 23.9].map(at), [false, false]);
  assert.deepEqual([24, 24.1, 33.9].map(at), [true, false, false], "one is free again, not all of them");
  assert.deepEqual([34, 34].map(at), [true, false], "those that did not go out were not counted");
});

test("an email that goes out in any case takes the place of an ordinary one", () => {
  const day = mailAllowance(3);
  for (let i = 0; i < 2; i++) day.wentOut(0);
  assert.deepEqual([day.mayGoOut(1), day.mayGoOut(2)], [true, false]);
});
