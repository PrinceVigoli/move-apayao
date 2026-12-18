import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  SHIFT_CHECK_GROUPS,
  SHIFT_CHECK_ITEMS,
  SHIFT_CHECK_NOTE_MAX,
  SHIFT_CHECK_REQUIRED_CODE,
  SHIFT_CHECK_REQUIRED_MESSAGE,
  ShiftCheckBody,
  checkStopAction,
  dayCheckStatus,
  evaluateCheck,
  goOnlineDecision,
  hasPassedToday,
  runActionNeedsCheck,
  shiftValidFor,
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
  assert.equal(SHIFT_CHECK_REQUIRED_CODE, "SHIFT_CHECK_REQUIRED");
  assert.equal(SHIFT_CHECK_REQUIRED_MESSAGE, "Complete today's pre-shift check before going online.");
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

test("hasPassedToday: the Manila midnight boundary is 16:00Z", () => {
  const passedLate = [{ passed: true, checkedAt: new Date("2026-12-15T15:59:59.999Z") }];
  // 23:59:59.999 Manila on the 15th: still the same Manila day.
  assert.equal(hasPassedToday(passedLate, new Date("2026-12-15T15:59:59.999Z")), true);
  // 00:00 Manila on the 16th: yesterday's pass no longer counts.
  assert.equal(hasPassedToday(passedLate, new Date("2026-12-15T16:00:00.000Z")), false);

  const passedAtMidnight = [{ passed: true, checkedAt: new Date("2026-12-15T16:00:00.000Z") }];
  assert.equal(hasPassedToday(passedAtMidnight, new Date("2026-12-16T15:59:59.999Z")), true);
  assert.equal(hasPassedToday(passedAtMidnight, new Date("2026-12-15T15:59:59.999Z")), false);
});

test("hasPassedToday: the latest attempt of the day decides (M3 ruling)", () => {
  const now = new Date("2026-12-16T02:00:00Z");
  const pass = (h: string) => ({ passed: true, checkedAt: new Date(`2026-12-16T${h}Z`) });
  const fail = (h: string) => ({ passed: false, checkedAt: new Date(`2026-12-16T${h}Z`) });
  assert.equal(hasPassedToday([], now), false);
  assert.equal(hasPassedToday([fail("01:00:00")], now), false);
  // A later failed attempt revokes the earlier pass.
  assert.equal(hasPassedToday([pass("00:30:00"), fail("01:00:00")], now), false);
  // A retake that passes clears it again; input order doesn't matter.
  assert.equal(hasPassedToday([pass("01:30:00"), fail("01:00:00"), pass("00:30:00")], now), true);
  // Yesterday's later attempt never counts for today.
  assert.equal(
    hasPassedToday([pass("00:30:00"), { passed: false, checkedAt: new Date("2026-12-15T15:00:00Z") }], now),
    true,
  );
});

test("checkStopAction: idle shifts end, busy ones are held, off shift is untouched", () => {
  assert.equal(checkStopAction({ onShift: false, activeWork: false }), "none");
  assert.equal(checkStopAction({ onShift: false, activeWork: true }), "none");
  assert.equal(checkStopAction({ onShift: true, activeWork: false }), "end_shift");
  assert.equal(checkStopAction({ onShift: true, activeWork: true }), "hold");
});

test("goOnlineDecision: header-gated, offline never blocked", () => {
  // Old app (no X-Move-App): no new check, as in Task 1.
  assert.equal(goOnlineDecision({ app: null, goingOnline: true, passedToday: false }), "allow");
  // New app without a pass today: refused.
  assert.equal(goOnlineDecision({ app: "trike-driver", goingOnline: true, passedToday: false }), "shift_check_required");
  assert.equal(goOnlineDecision({ app: "ejeep-driver", goingOnline: true, passedToday: false }), "shift_check_required");
  // New app with a pass today: allowed.
  assert.equal(goOnlineDecision({ app: "trike-driver", goingOnline: true, passedToday: true }), "allow");
  // Going offline is never blocked.
  assert.equal(goOnlineDecision({ app: "trike-driver", goingOnline: false, passedToday: false }), "allow");
  assert.equal(goOnlineDecision({ app: null, goingOnline: false, passedToday: false }), "allow");
});

test("shiftValidFor (C2): a shift started with today's check is valid until Manila midnight", () => {
  // Old-app shifts carry no check date and are never cut off.
  assert.equal(shiftValidFor(null, false, new Date("2026-12-15T16:00:00Z")), true);
  assert.equal(shiftValidFor("2026-12-15", true, new Date("2026-12-15T15:59:59.999Z")), true);
  assert.equal(shiftValidFor("2026-12-15", true, new Date("2026-12-15T16:00:00.000Z")), false);
  assert.equal(shiftValidFor("2026-12-16", true, new Date("2026-12-15T16:00:00.000Z")), true);
  // M3: today's latest attempt failed (or a hold with no pass yet) → no offers.
  assert.equal(shiftValidFor("2026-12-16", false, new Date("2026-12-15T16:00:00.000Z")), false);
});

test("runActionNeedsCheck (C19): only a driver, only boarding and start, only with the header, only without a pass", () => {
  const app = "ejeep-driver" as const;
  for (const action of ["boarding", "start"] as const) {
    assert.equal(runActionNeedsCheck({ action, app, role: "driver", passedToday: false }), true);
    assert.equal(runActionNeedsCheck({ action, app, role: "driver", passedToday: true }), false);
    assert.equal(runActionNeedsCheck({ action, app: null, role: "driver", passedToday: false }), false);
    for (const role of ["admin", "superadmin"]) {
      assert.equal(runActionNeedsCheck({ action, app, role, passedToday: false }), false, role);
    }
  }
  for (const action of ["next_stop", "cancel"] as const) {
    assert.equal(runActionNeedsCheck({ action, app, role: "driver", passedToday: false }), false);
    assert.equal(runActionNeedsCheck({ action, app: null, role: "driver", passedToday: false }), false);
  }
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
