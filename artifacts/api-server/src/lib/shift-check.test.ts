import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  SHIFT_CHECK_GROUPS,
  SHIFT_CHECK_ITEMS,
  SHIFT_CHECK_NOTE_MAX,
  ShiftCheckBody,
  dayCheckStatus,
  evaluateCheck,
  summariseDay,
} from "./shift-check";

const allYes = () => Object.fromEntries(SHIFT_CHECK_ITEMS.map((item) => [item.id, true]));

test("the checklist is Part 15's eight items, in order, with the exact labels", () => {
  assert.deepEqual(
    SHIFT_CHECK_ITEMS.map((item) => [item.group, item.id, item.label]),
    [
      ["fitness", "rested", "I slept enough and feel rested."],
      ["fitness", "well", "I feel well enough to drive safely."],
      [
        "fitness",
        "no_alcohol",
        "I have not had alcohol, or any drug or medicine that makes me drowsy, in the last 12 hours.",
      ],
      ["fitness", "licence", "I have my driver's licence with me."],
      ["vehicle", "brakes_lights", "Brakes, lights and horn work."],
      ["vehicle", "tyres", "Tyres look OK — no flats or damage."],
      ["vehicle", "battery", "The battery is charged enough for my shift."],
      ["vehicle", "no_warnings", "No warning lights, smoke or unusual noises."],
    ],
  );
  assert.deepEqual(SHIFT_CHECK_GROUPS, [
    { id: "fitness", label: "Fit to drive" },
    { id: "vehicle", label: "Vehicle" },
  ]);
  assert.equal(SHIFT_CHECK_NOTE_MAX, 300);
});

test("evaluateCheck: all Yes passes with no failed items", () => {
  assert.deepEqual(evaluateCheck(allYes()), { ok: true, passed: true, failedItems: [] });
});

test("evaluateCheck: any No fails and lists those items in checklist order", () => {
  const answers = { ...allYes(), battery: false, rested: false };
  assert.deepEqual(evaluateCheck(answers), { ok: true, passed: false, failedItems: ["rested", "battery"] });
});

test("evaluateCheck: a missing item is an error, never a silent No or Yes", () => {
  const { licence: _omit, ...answers } = allYes();
  const result = evaluateCheck(answers);
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.missingItems.includes("licence"));
});

test("evaluateCheck: an unknown key is an error", () => {
  const result = evaluateCheck({ ...allYes(), seatbelt: true });
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.unknownItems.includes("seatbelt"));
});

test("evaluateCheck: non-boolean answers and non-objects are errors (nothing is pre-selected)", () => {
  for (const bad of [{ ...allYes(), well: "yes" }, { ...allYes(), well: null }, { ...allYes(), well: 1 }]) {
    const result = evaluateCheck(bad);
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.ok(!result.ok && result.missingItems.includes("well"));
  }
  for (const bad of [null, undefined, "all", 1, [], [true]]) {
    assert.equal(evaluateCheck(bad).ok, false, String(bad));
  }
});

test("ShiftCheckBody: note is optional, trimmed, at most 300 characters; clientRequestId is required", () => {
  const base = { answers: allYes(), clientRequestId: "a1b2c3d4-0000-4000-8000-000000000000" };
  assert.equal(ShiftCheckBody.safeParse(base).success, true);
  const trimmed = ShiftCheckBody.parse({ ...base, note: "  charged the battery  " });
  assert.equal(trimmed.note, "charged the battery");
  assert.equal(ShiftCheckBody.parse({ ...base, note: "   " }).note, null);
  assert.equal(ShiftCheckBody.safeParse({ ...base, note: "x".repeat(300) }).success, true);
  assert.equal(ShiftCheckBody.safeParse({ ...base, note: "x".repeat(301) }).success, false);
  assert.equal(ShiftCheckBody.safeParse({ answers: allYes() }).success, false);
  assert.equal(ShiftCheckBody.safeParse({ ...base, clientRequestId: "short" }).success, false);
});

test("dayCheckStatus: Passed / Failed / Failed then passed / Not done", () => {
  const at = (h: number) => new Date(`2026-12-16T0${h}:00:00Z`);
  assert.equal(dayCheckStatus([]), "not_done");
  assert.equal(dayCheckStatus([{ passed: true, checkedAt: at(1) }]), "passed");
  assert.equal(dayCheckStatus([{ passed: false, checkedAt: at(1) }]), "failed");
  assert.equal(dayCheckStatus([{ passed: false, checkedAt: at(1) }, { passed: false, checkedAt: at(2) }]), "failed");
  // Order of the input doesn't matter; time does.
  assert.equal(
    dayCheckStatus([{ passed: true, checkedAt: at(3) }, { passed: false, checkedAt: at(1) }]),
    "failed_then_passed",
  );
  // M3: the latest attempt decides, so a failure after a pass is "failed"...
  assert.equal(
    dayCheckStatus([{ passed: true, checkedAt: at(1) }, { passed: false, checkedAt: at(2) }]),
    "failed",
  );
  // ...and a pass after that is "failed then passed".
  assert.equal(
    dayCheckStatus([
      { passed: true, checkedAt: at(1) },
      { passed: false, checkedAt: at(2) },
      { passed: true, checkedAt: at(3) },
    ]),
    "failed_then_passed",
  );
});

test("summariseDay: last check time, failed items across the day (checklist order), latest note", () => {
  const summary = summariseDay([
    { passed: false, checkedAt: new Date("2026-12-16T01:00:00Z"), failedItems: ["battery"], note: "charging" },
    { passed: false, checkedAt: new Date("2026-12-16T00:00:00Z"), failedItems: ["tyres", "rested"], note: null },
    { passed: true, checkedAt: new Date("2026-12-16T02:00:00Z"), failedItems: [], note: null },
  ]);
  assert.deepEqual(summary, {
    status: "failed_then_passed",
    lastCheckedAt: new Date("2026-12-16T02:00:00Z"),
    failedItems: ["rested", "tyres", "battery"],
    note: "charging",
    attempts: 3,
  });
  assert.deepEqual(summariseDay([]), { status: "not_done", lastCheckedAt: null, failedItems: [], note: null, attempts: 0 });
});

test("the migration keeps every attempt and never cascades on user delete (C17, rule 23)", () => {
  const src = readFileSync(new URL("../../../../lib/db/drizzle/0019_driver_shift_checks.sql", import.meta.url), "utf8");
  assert.match(src, /CREATE TABLE "driver_shift_checks"/);
  assert.doesNotMatch(src, /ON DELETE cascade/i);
  assert.match(src, /driver_shift_checks_manila_date_driver_idx/);
  assert.match(src, /CREATE UNIQUE INDEX "driver_shift_checks_driver_client_request_idx"/);
  assert.match(src, /guard_deleted_account_write\('driver_id'\)/);
  assert.match(src, /ADD COLUMN "shift_check_date" date/);
  for (const name of ["passed_check", "note_length_check", "app_check"]) {
    assert.match(src, new RegExp(`CONSTRAINT "driver_shift_checks_${name}" CHECK`), name);
  }
});

test("account deletion covers driver_shift_checks (rule 23)", () => {
  const src = readFileSync(new URL("../routes/account-deletion.ts", import.meta.url), "utf8");
  assert.match(src, /update driver_shift_checks set note=null where driver_id=\$\{uid\}/);
  assert.match(src, /select count\(\*\) from driver_shift_checks where driver_id=\$\{uid\}/);
});

test("owner decision 2026-12-23: no server path requires the pre-shift check", async () => {
  const { readdirSync } = await import("node:fs");
  const root = new URL("../", import.meta.url);
  const files = readdirSync(root, { recursive: true, encoding: "utf8" })
    .map((f) => f.replace(/\\/g, "/"))
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  const gate = /SHIFT_CHECK_REQUIRED|shiftCheckRequiredBody|shiftCheckStillValid|shiftCheckValidSql|stopNewWorkForCheck|passedCheckToday|"shift_check_required"/;
  const offenders = files.filter((f) => gate.test(readFileSync(new URL(f, root), "utf8")));
  assert.deepEqual(offenders, []);
});
