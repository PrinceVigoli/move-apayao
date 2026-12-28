import assert from "node:assert/strict";
import { test } from "node:test";
import { mailAllowance, ordinaryEmailsPerDay } from "./mail-allowance";

test("100 emails of the day are kept for an SOS; a day has 300 unless SMTP_DAILY_LIMIT is a whole number above 100", () => {
  for (const [value, left] of [["300", 200], ["101", 1], ["1000", 900], [" 500 ", 400]] as const) assert.equal(ordinaryEmailsPerDay(value), left, value);
  for (const value of [undefined, "", "  ", "100", "0", "-500", "250.5", "many", "Infinity"]) assert.equal(ordinaryEmailsPerDay(value), 200, value);
});

test("when the emails are used up, the next one goes out when the oldest is 24 hours old", () => {
  const mayGoOut = mailAllowance(3);
  const at = (hour: number) => mayGoOut(hour * 60 * 60 * 1000);
  assert.deepEqual([0, 10, 20].map(at), [true, true, true]);
  assert.deepEqual([20, 23.9].map(at), [false, false]);
  assert.deepEqual([24, 24.1, 33.9].map(at), [true, false, false], "one is free again, not all of them");
  assert.deepEqual([34, 34].map(at), [true, false], "those that did not go out were not counted");
});
