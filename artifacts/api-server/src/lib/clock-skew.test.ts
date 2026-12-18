import assert from "node:assert/strict";
import test from "node:test";
import { CLOCK_SKEW_TOLERANCE_MS, correctCapture } from "./clock-skew";

const SERVER_NOW = new Date("2026-12-17T08:00:00.000Z");
const at = (offsetMs: number) => new Date(SERVER_NOW.getTime() + offsetMs);

test("correctCapture (C5): no sentAt keeps today's behaviour", () => {
  assert.deepEqual(correctCapture(at(-30_000), null, SERVER_NOW), { capturedAt: at(-30_000), skewMs: 0, corrected: false });
  assert.deepEqual(correctCapture(at(-30_000), undefined, SERVER_NOW).capturedAt, at(-30_000));
});

test("correctCapture (C5): skew within 60 s is left alone", () => {
  assert.equal(CLOCK_SKEW_TOLERANCE_MS, 60_000);
  const result = correctCapture(at(-5_000), at(59_000), SERVER_NOW);
  assert.deepEqual(result.capturedAt, at(-5_000));
  assert.equal(result.corrected, false);
});

test("correctCapture (C5): a phone 6 minutes fast is shifted back, so its point is not in the future", () => {
  // The phone's clock reads 6 min ahead: captured 30 s ago by real time.
  const sixFast = 6 * 60_000;
  const result = correctCapture(at(sixFast - 30_000), at(sixFast), SERVER_NOW);
  assert.deepEqual(result.capturedAt, at(-30_000));
  assert.equal(result.skewMs, -sixFast);
  assert.equal(result.corrected, true);
});

test("correctCapture (C5): a phone 10 minutes slow is shifted forward", () => {
  const tenSlow = -10 * 60_000;
  const result = correctCapture(at(tenSlow - 15_000), at(tenSlow), SERVER_NOW);
  assert.deepEqual(result.capturedAt, at(-15_000));
  assert.equal(result.corrected, true);
});
