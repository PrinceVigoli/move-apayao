/**
 * Owner decision 2026-12-23: drivers never do a pre-shift check. "Go online"
 * goes straight online in every mode (e-jeep runs, e-trike route, c-trike
 * home and terminal), nothing opens a check screen, and no "Today's check"
 * line shows. An older server that still answers SHIFT_CHECK_REQUIRED gets a
 * plain error message, never a check screen.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { OLDER_SERVER_CHECK_MESSAGE, isOlderServerCheckError } from "./older-server-check";
import { offlineAwareErrorMessage } from "./offline-errors";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const apiError = (status: number, data: unknown = null) => Object.assign(new Error("x"), { status, data });
const olderServer409 = () =>
  apiError(409, { error: "Complete today's pre-shift check before going online.", code: "SHIFT_CHECK_REQUIRED" });

/** Every app source file (not tests, not node_modules). */
function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
    }
  };
  for (const d of ["app", "components", "contexts", "hooks", "lib"]) walk(join(ROOT, d));
  return out;
}

test("an older server's SHIFT_CHECK_REQUIRED is recognised by its 409 and code only", () => {
  assert.equal(isOlderServerCheckError(olderServer409()), true);
  assert.equal(isOlderServerCheckError(apiError(409, { error: "Already queued" })), false);
  assert.equal(isOlderServerCheckError(apiError(400, { code: "SHIFT_CHECK_REQUIRED" })), false);
  assert.equal(isOlderServerCheckError(new TypeError("Network request failed")), false);
  assert.equal(isOlderServerCheckError(null), false);
});

test("going online against an older server shows a plain message, not the server's check wording", () => {
  const msg = offlineAwareErrorMessage(olderServer409(), "Could not go online.");
  assert.equal(msg, OLDER_SERVER_CHECK_MESSAGE);
  assert.doesNotMatch(msg, /pre-shift|check/i);
  // Other server answers keep their own text.
  assert.equal(offlineAwareErrorMessage(apiError(409, { error: "Already queued" }), "x"), "Already queued");
});

test("the pre-shift check screen and its route are gone", () => {
  assert.equal(existsSync(join(ROOT, "app/shift-check.tsx")), false);
  assert.equal(existsSync(join(ROOT, "lib/shift-check.ts")), false);
  assert.equal(existsSync(join(ROOT, "lib/shift-check-nav.ts")), false);
  assert.equal(existsSync(join(ROOT, "hooks/useShiftCheckStatus.ts")), false);
  assert.doesNotMatch(readFileSync(join(ROOT, "app/_layout.tsx"), "utf8"), /name="shift-check"/);
});

test("no screen opens a check, fetches its status, or shows check copy", () => {
  const banned = [
    /openShiftCheck/,
    /\/shift-check\b/,
    /ShiftCheck(Status)?\b/,
    /getMyShiftCheck|useGetMyShiftCheck/,
    /pre-shift check/i,
    /Today's check/,
  ];
  for (const file of sourceFiles()) {
    const src = readFileSync(file, "utf8");
    for (const re of banned) assert.doesNotMatch(src, re, `${file} matches ${re}`);
  }
});

test("go-online goes straight to location and the server, with no check step", () => {
  const ctx = readFileSync(join(ROOT, "contexts/DriverStatusContext.tsx"), "utf8");
  const goOnline = ctx.slice(ctx.indexOf("const goOnline = useCallback"), ctx.indexOf("const goOffline = useCallback"));
  assert.ok(goOnline.length > 0);
  assert.doesNotMatch(goOnline, /shift.?check|pre-?shift|SHIFT_CHECK/i);
  assert.match(goOnline, /requestForegroundPermissionsAsync/);
  assert.match(goOnline, /updateAvailability\.mutateAsync\(\{ data: \{ isAvailable: true \} \}\)/);
  assert.match(goOnline, /setError\(offlineAwareErrorMessage\(e, "Could not go online\."\)\)/);
});
