import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import {
  BPM_MAX,
  BPM_MIN,
  BREAK_GAP_MS,
  MAX_WINDOW_MS,
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  PAIRING_TTL_MS,
  SUMMARY_FUTURE_TOLERANCE_MS,
  WELLNESS_CONSENT_VERSION,
  WELLNESS_RETENTION_DAYS,
  WELLNESS_SETTING_KEY,
  WellnessSummaryBody,
  consentIsCurrent,
  drivingTimes,
  hasWellnessAccess,
  hashWellnessSecret,
  isPairingCodeFormat,
  isPlausibleSummary,
  isPollSecretFormat,
  isWellnessDeviceTokenFormat,
  isWindowInShift,
  newPairingCode,
  newPollSecret,
  newWellnessDeviceToken,
  normalisePairingCode,
  readWellnessDeviceAuthorization,
  wellnessIngestRateKey,
  workdayHour,
  type SummaryWindow,
} from "./wellness";
import { WELLNESS_STATS_CONSENT_VERSION } from "./wellness-stats";

const NOW = new Date("2026-12-16T02:00:00.000Z");
const min = (n: number) => n * 60_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

// ---- constants (Part 13, verbatim) -------------------------------------------

test("Part 13 constants", () => {
  assert.equal(WELLNESS_CONSENT_VERSION, "2026-12-18");
  assert.equal(WELLNESS_SETTING_KEY, "wellness_monitoring_enabled");
  assert.equal(WELLNESS_RETENTION_DAYS, 30);
  assert.equal(BPM_MIN, 30);
  assert.equal(BPM_MAX, 220);
  assert.equal(MAX_WINDOW_MS, min(10));
  assert.equal(PAIRING_TTL_MS, min(10));
  assert.equal(BREAK_GAP_MS, min(15));
  assert.equal(PAIRING_CODE_LENGTH, 6);
});

test("consent under the current note counts toward the anonymous statistics", () => {
  // The note now tells drivers about the statistics, so agreeing to it must count.
  assert.ok(WELLNESS_CONSENT_VERSION >= WELLNESS_STATS_CONSENT_VERSION);
});

// ---- isPlausibleSummary ------------------------------------------------------

function summary(overrides: Partial<SummaryWindow> = {}): SummaryWindow {
  return {
    windowStart: ago(min(6)),
    windowEnd: ago(min(1)),
    avgBpm: 82.5,
    minBpm: 70,
    maxBpm: 101,
    sampleCount: 60,
    ...overrides,
  };
}

test("isPlausibleSummary: an ordinary 5-minute summary is plausible", () => {
  assert.equal(isPlausibleSummary(summary(), NOW), true);
});

test("isPlausibleSummary: bpm edges are 30 and 220 inclusive", () => {
  assert.equal(isPlausibleSummary(summary({ minBpm: 30, avgBpm: 30, maxBpm: 30 }), NOW), true);
  assert.equal(isPlausibleSummary(summary({ minBpm: 220, avgBpm: 220, maxBpm: 220 }), NOW), true);
  assert.equal(isPlausibleSummary(summary({ minBpm: 29, avgBpm: 40 }), NOW), false, "min below 30");
  assert.equal(isPlausibleSummary(summary({ minBpm: 29.9, avgBpm: 40 }), NOW), false, "min just below 30");
  assert.equal(isPlausibleSummary(summary({ maxBpm: 221, avgBpm: 100 }), NOW), false, "max above 220");
  assert.equal(isPlausibleSummary(summary({ maxBpm: 220.1 }), NOW), false, "max just above 220");
});

test("isPlausibleSummary: min > max, or an average outside min..max, is not plausible", () => {
  assert.equal(isPlausibleSummary(summary({ minBpm: 90, maxBpm: 80, avgBpm: 85 }), NOW), false, "min > max");
  assert.equal(isPlausibleSummary(summary({ minBpm: 70, maxBpm: 90, avgBpm: 95 }), NOW), false, "avg > max");
  assert.equal(isPlausibleSummary(summary({ minBpm: 70, maxBpm: 90, avgBpm: 65 }), NOW), false, "avg < min");
  assert.equal(isPlausibleSummary(summary({ minBpm: 80, maxBpm: 80, avgBpm: 80 }), NOW), true, "a flat window");
});

test("isPlausibleSummary: the window is at most 10 minutes and must end after it starts", () => {
  const end = ago(min(1));
  const start = (ms: number) => new Date(end.getTime() - ms);
  assert.equal(isPlausibleSummary(summary({ windowStart: start(min(10)), windowEnd: end }), NOW), true, "exactly 10 min");
  assert.equal(isPlausibleSummary(summary({ windowStart: start(min(10) + 1), windowEnd: end }), NOW), false, "10 min + 1 ms");
  assert.equal(isPlausibleSummary(summary({ windowStart: end, windowEnd: end }), NOW), false, "empty window");
  assert.equal(isPlausibleSummary(summary({ windowStart: new Date(end.getTime() + 1), windowEnd: end }), NOW), false, "reversed");
});

test("isPlausibleSummary: a window in the future is not plausible (60 s of clock tolerance)", () => {
  const future = (ms: number) => summary({ windowStart: new Date(NOW.getTime() + ms - min(5)), windowEnd: new Date(NOW.getTime() + ms) });
  assert.equal(SUMMARY_FUTURE_TOLERANCE_MS, 60_000);
  assert.equal(isPlausibleSummary(future(0), NOW), true, "ends now");
  assert.equal(isPlausibleSummary(future(60_000), NOW), true, "ends at the tolerance");
  assert.equal(isPlausibleSummary(future(60_001), NOW), false, "ends past the tolerance");
  assert.equal(isPlausibleSummary(future(min(30)), NOW), false, "far future");
  const startsInFuture = summary({ windowStart: new Date(NOW.getTime() + min(2)), windowEnd: new Date(NOW.getTime() + min(3)) });
  assert.equal(isPlausibleSummary(startsInFuture, NOW), false);
});

test("isPlausibleSummary: sample count is a positive integer; values must be finite", () => {
  assert.equal(isPlausibleSummary(summary({ sampleCount: 1 }), NOW), true);
  assert.equal(isPlausibleSummary(summary({ sampleCount: 0 }), NOW), false);
  assert.equal(isPlausibleSummary(summary({ sampleCount: 2.5 }), NOW), false);
  assert.equal(isPlausibleSummary(summary({ avgBpm: Number.NaN }), NOW), false);
  assert.equal(isPlausibleSummary(summary({ windowEnd: new Date(Number.NaN) }), NOW), false);
});

test("WellnessSummaryBody: the watch's JSON shape, with an optional sentAt", () => {
  const body = {
    windowStart: "2026-12-16T01:54:00.000Z",
    windowEnd: "2026-12-16T01:59:00.000Z",
    avgBpm: 82.4,
    minBpm: 70,
    maxBpm: 101,
    sampleCount: 60,
  };
  const parsed = WellnessSummaryBody.parse(body);
  assert.equal(parsed.windowStart.toISOString(), body.windowStart);
  assert.equal(parsed.sentAt, undefined);
  assert.equal(WellnessSummaryBody.parse({ ...body, sentAt: "2026-12-16T01:59:01Z" }).sentAt?.toISOString(), "2026-12-16T01:59:01.000Z");
  assert.equal(WellnessSummaryBody.safeParse({ ...body, minBpm: "70" }).success, false);
  // M2: sampleCount is an integer of at most 10 000, so a huge value is a 400,
  // never an `integer out of range` 500 that logs the bpm parameters.
  assert.equal(WellnessSummaryBody.safeParse({ ...body, sampleCount: 10_000 }).success, true);
  assert.equal(WellnessSummaryBody.safeParse({ ...body, sampleCount: 10_001 }).success, false);
  assert.equal(WellnessSummaryBody.safeParse({ ...body, sampleCount: 1e10 }).success, false);
  assert.equal(WellnessSummaryBody.safeParse({ ...body, sampleCount: 2.5 }).success, false);
  assert.equal(WellnessSummaryBody.safeParse({ ...body, windowStart: "yesterday" }).success, false);
  assert.equal(WellnessSummaryBody.safeParse({ ...body, extra: 1 }).success, false, "strict: no extra fields");
});

test("isWindowInShift: the whole window lies inside the shift; one starting before it is out (gap 1)", () => {
  const shiftStart = ago(min(2));
  assert.equal(isWindowInShift(ago(min(3)), shiftStart), false, "straddles the shift start");
  assert.equal(isWindowInShift(new Date(shiftStart.getTime() - 1), shiftStart), false, "1 ms before");
  assert.equal(isWindowInShift(shiftStart, shiftStart), true, "exactly at the shift start");
  assert.equal(isWindowInShift(ago(min(1)), shiftStart), true);
  assert.equal(isWindowInShift(ago(min(1)), null), false, "no shift");
});

test("workdayHour: hours into the working day, 1 to 6 (6 = 6th and later), null when unknown", () => {
  const start = new Date("2026-12-16T22:00:00.000Z"); // 06:00 Manila
  const after = (ms: number) => new Date(start.getTime() + ms);
  assert.equal(workdayHour(start, null), null, "no working-day start");
  assert.equal(workdayHour(start, start), 1, "at the start");
  assert.equal(workdayHour(after(min(60) - 1_000), start), 1, "59 min 59 s");
  assert.equal(workdayHour(after(min(60)), start), 2, "exactly 60 min");
  assert.equal(workdayHour(after(min(130)), start), 3, "2 h 10 min");
  assert.equal(workdayHour(after(min(5 * 60)), start), 6, "5 h");
  assert.equal(workdayHour(after(min(9 * 60)), start), 6, "9 h");
  assert.equal(workdayHour(after(min(20 * 60)), start), 6, "20 h");
  assert.equal(workdayHour(new Date(start.getTime() - 1), start), null, "before the start");
});

// ---- drivingTimes ------------------------------------------------------------

test("drivingTimes: off shift gives nulls", () => {
  assert.deepEqual(drivingTimes(null, [{ start: ago(min(30)), end: null }], NOW), {
    onShiftMinutes: null,
    sinceLastBreakMinutes: null,
  });
});

test("drivingTimes: no runs — a short idle stretch is not a break, a 15-minute one is", () => {
  assert.deepEqual(drivingTimes(ago(min(10)), [], NOW), { onShiftMinutes: 10, sinceLastBreakMinutes: 10 });
  assert.deepEqual(drivingTimes(ago(min(15)), [], NOW), { onShiftMinutes: 15, sinceLastBreakMinutes: 0 });
  assert.deepEqual(drivingTimes(ago(min(90)), [], NOW), { onShiftMinutes: 90, sinceLastBreakMinutes: 0 });
});

test("drivingTimes: back-to-back legs count as continuous driving", () => {
  const shift = ago(min(120));
  const runs = [
    { start: ago(min(115)), end: ago(min(65)) },
    { start: ago(min(60)), end: ago(min(10)) },
    { start: ago(min(5)), end: null },
  ];
  // Shift start → first leg is 5 min, legs 5 min apart: all one block from shift start.
  assert.deepEqual(drivingTimes(shift, runs, NOW), { onShiftMinutes: 120, sinceLastBreakMinutes: 120 });
});

test("drivingTimes: the 15-minute gap boundary", () => {
  const shift = ago(min(200));
  const run = (startAgo: number, endAgo: number | null) => ({ start: ago(startAgo), end: endAgo === null ? null : ago(endAgo) });
  // Exactly 15 min between legs: a break, so the clock restarts at the second leg.
  assert.equal(drivingTimes(shift, [run(min(195), min(100)), run(min(85), null)], NOW).sinceLastBreakMinutes, 85);
  // One millisecond less: not a break, still the block from the shift start.
  assert.equal(drivingTimes(shift, [run(min(195), min(100)), run(min(85) + 1, null)], NOW).sinceLastBreakMinutes, 200);
  // A 15-minute gap after the shift starts, before the first leg, is a break too.
  assert.equal(drivingTimes(shift, [run(min(185), null)], NOW).sinceLastBreakMinutes, 185);
  // Idle now for exactly 15 min after the last leg: on a break.
  assert.equal(drivingTimes(shift, [run(min(195), min(15))], NOW).sinceLastBreakMinutes, 0);
  // Idle now for 14 min: no break yet.
  assert.equal(drivingTimes(shift, [run(min(195), min(14))], NOW).sinceLastBreakMinutes, 200);
});

test("drivingTimes: runs are clipped to the shift, unordered and overlapping input is fine", () => {
  const shift = ago(min(60));
  const runs = [
    { start: ago(min(20)), end: null },
    { start: ago(min(300)), end: ago(min(200)) }, // before the shift: ignored
    { start: ago(min(80)), end: ago(min(40)) }, // started before the shift: clipped
    { start: ago(min(45)), end: ago(min(30)) }, // overlaps the one above
  ];
  assert.deepEqual(drivingTimes(shift, runs, NOW), { onShiftMinutes: 60, sinceLastBreakMinutes: 60 });
  // A run "starting" in the future is ignored.
  assert.deepEqual(drivingTimes(ago(min(30)), [{ start: new Date(NOW.getTime() + min(5)), end: null }], NOW), {
    onShiftMinutes: 30,
    sinceLastBreakMinutes: 0,
  });
  // A shift start in the future (clock drift) never goes negative.
  assert.deepEqual(drivingTimes(new Date(NOW.getTime() + 5_000), [], NOW), { onShiftMinutes: 0, sinceLastBreakMinutes: 0 });
});

// ---- pairing code, secrets, tokens ------------------------------------------

test("pairing code alphabet: uppercase alphanumeric with no lookalike characters", () => {
  assert.equal(PAIRING_CODE_ALPHABET, "ABCDEFGHJKMNPQRSTUVWXYZ23456789");
  for (const lookalike of ["0", "O", "1", "I", "L"]) assert.ok(!PAIRING_CODE_ALPHABET.includes(lookalike), lookalike);
  assert.equal(new Set(PAIRING_CODE_ALPHABET).size, PAIRING_CODE_ALPHABET.length, "no duplicates");
  assert.match(PAIRING_CODE_ALPHABET, /^[A-Z2-9]+$/);
});

test("pairing code format: 6 characters from the alphabet, every character reachable", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 2000; i++) {
    const code = newPairingCode();
    assert.match(code, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
    assert.equal(isPairingCodeFormat(code), true);
    for (const ch of code) seen.add(ch);
  }
  assert.equal(seen.size, PAIRING_CODE_ALPHABET.length, "uniform over the whole alphabet");
  for (const bad of ["ABC12", "ABCDEFG", "ABC10O", "abc234", "ABC-23", "", null, 123456]) {
    assert.equal(isPairingCodeFormat(bad), false, String(bad));
  }
});

test("normalisePairingCode: what a driver types becomes the canonical code", () => {
  assert.equal(normalisePairingCode(" abc 234 "), "ABC234");
  assert.equal(normalisePairingCode("abc-234"), "ABC234");
  assert.equal(normalisePairingCode("ABC234"), "ABC234");
  assert.equal(isPairingCodeFormat(normalisePairingCode("o0o0o0")), false, "lookalikes are not guessed");
});

test("secrets and tokens: random, only their SHA-256 hex is stored", () => {
  const a = newPollSecret();
  const b = newPollSecret();
  assert.notEqual(a, b);
  assert.equal(isPollSecretFormat(a), true);
  assert.equal(isPollSecretFormat("short"), false);
  assert.equal(hashWellnessSecret(a), createHash("sha256").update(a).digest("hex"));
  assert.match(hashWellnessSecret(a), /^[0-9a-f]{64}$/);

  const token = newWellnessDeviceToken();
  assert.match(token, /^movewell_[A-Za-z0-9_-]{43}$/);
  assert.equal(isWellnessDeviceTokenFormat(token), true);
  assert.equal(isWellnessDeviceTokenFormat(`movegps_${token.slice(9)}`), false, "a GPS device token is not a wellness token");
  assert.equal(readWellnessDeviceAuthorization(`Device ${token}`), token);
  assert.equal(readWellnessDeviceAuthorization(`device   ${token}`), token);
  assert.equal(readWellnessDeviceAuthorization(`Bearer ${token}`), null);
  assert.equal(readWellnessDeviceAuthorization(undefined), null);
  assert.equal(readWellnessDeviceAuthorization("Device not-a-token"), null);
});

test("wellnessIngestRateKey never contains the raw token", () => {
  const token = newWellnessDeviceToken();
  const key = wellnessIngestRateKey(token);
  assert.ok(!key.includes(token.slice(9, 30)));
  assert.equal(key, wellnessIngestRateKey(token), "stable");
  assert.notEqual(key, wellnessIngestRateKey(newWellnessDeviceToken()));
});

// ---- access, consent ---------------------------------------------------------

test("hasWellnessAccess: superadmins always; admins only when granted; nobody else", () => {
  assert.equal(hasWellnessAccess({ role: "superadmin" }), true);
  assert.equal(hasWellnessAccess({ role: "superadmin", canViewWellness: false }), true);
  assert.equal(hasWellnessAccess({ role: "admin", canViewWellness: true }), true);
  assert.equal(hasWellnessAccess({ role: "admin", canViewWellness: false }), false);
  assert.equal(hasWellnessAccess({ role: "admin" }), false);
  for (const role of ["municipal_admin", "developer", "driver", "driver_applicant", "passenger"]) {
    assert.equal(hasWellnessAccess({ role, canViewWellness: true }), false, role);
  }
});

test("consentIsCurrent: an active consent of this version or later (stored >= bundled)", () => {
  assert.equal(consentIsCurrent({ withdrawnAt: null, consentVersion: WELLNESS_CONSENT_VERSION }), true);
  assert.equal(consentIsCurrent({ withdrawnAt: null, consentVersion: "2027-01-01" }), true);
  assert.equal(consentIsCurrent({ withdrawnAt: null, consentVersion: "2026-12-01" }), false);
  assert.equal(consentIsCurrent({ withdrawnAt: NOW, consentVersion: WELLNESS_CONSENT_VERSION }), false);
  assert.equal(consentIsCurrent(null), false);
});

// ---- static wiring -----------------------------------------------------------

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("migration 0023: tables, one active device per driver, hashes only, insert guards", () => {
  const src = read("../../../../lib/db/drizzle/0023_driver_wellness.sql");
  for (const table of ["system_settings", "wellness_consents", "wellness_pairings", "wellness_devices", "wellness_summaries"]) {
    assert.match(src, new RegExp(`CREATE TABLE "${table}"`), table);
  }
  assert.match(src, /CREATE UNIQUE INDEX "wellness_devices_one_active" ON "wellness_devices" USING btree \("driver_id"\) WHERE "wellness_devices"\."revoked_at" is null/);
  assert.match(src, /ADD COLUMN "can_view_wellness" boolean DEFAULT false NOT NULL/);
  assert.match(src, /ADD COLUMN "shift_started_at" timestamp with time zone/);
  assert.match(src, /"code_hash" text NOT NULL/);
  assert.match(src, /"poll_secret_hash" text NOT NULL/);
  assert.match(src, /"token_hash" text NOT NULL/);
  assert.doesNotMatch(src, /"code" text/, "the raw pairing code is never stored");
  for (const table of ["wellness_consents", "wellness_devices", "wellness_summaries", "wellness_pairings"]) {
    assert.match(src, new RegExp(`CREATE TRIGGER ${table}_deleted_account_guard`), `${table} guard`);
  }
  assert.doesNotMatch(src, /INSERT INTO "system_settings"/i, "the switch is off by default: no row");
});

test("account deletion deletes the driver's wellness data (rule 23, C17)", () => {
  const src = read("../routes/account-deletion.ts");
  assert.match(src, /await deleteWellnessDataForAccount\(tx,uid\)/);
  const db = read("./wellness-db.ts");
  const fn = db.slice(db.indexOf("export async function deleteWellnessDataForAccount"));
  for (const table of ["wellnessSummariesTable", "wellnessPairingsTable", "wellnessDevicesTable", "wellnessConsentsTable"]) {
    assert.match(fn.slice(0, 1200), new RegExp(`delete\\(${table}\\)`), table);
  }
});

test("shift_started_at: set once by startDriverShift, cleared by endDriverShift (C3)", () => {
  const src = read("./driver-availability.ts");
  const start = src.slice(src.indexOf("export async function startDriverShift"), src.indexOf("export interface EndShiftResult"));
  assert.match(start, /shiftStartedAt: sql`coalesce\(\$\{driverProfilesTable\.shiftStartedAt\}, now\(\)\)`/);
  const end = src.slice(src.indexOf("export async function endDriverShift"), src.indexOf("export async function afterDriverShiftEnded"));
  assert.match(end, /shiftStartedAt: null/);
  // No other source file writes it.
  for (const file of ["../routes/drivers.ts", "../routes/auth.ts", "../routes/account-deletion.ts", "./wellness-db.ts"]) {
    assert.doesNotMatch(read(file), /shiftStartedAt:\s*(null|sql|new Date)/, file);
  }
});

test("workday_started_at: only startDriverShift writes it, on a new Manila day; ingest stores the working-day hour", () => {
  const src = read("./driver-availability.ts");
  const start = src.slice(src.indexOf("export async function startDriverShift"), src.indexOf("export interface EndShiftResult"));
  assert.match(start, /workdayStartedAt: sql`case/);
  assert.match(start, /\$\{MANILA_TODAY_SQL\}/);
  const end = src.slice(src.indexOf("export async function endDriverShift"), src.indexOf("export async function afterDriverShiftEnded"));
  assert.doesNotMatch(end, /workdayStartedAt/, "going offline keeps the working-day start");
  for (const file of ["../routes/drivers.ts", "../routes/auth.ts", "../routes/account-deletion.ts", "./wellness-db.ts"]) {
    assert.doesNotMatch(read(file), /workdayStartedAt:/, file);
  }
  const db = read("./wellness-db.ts");
  const ingest = db.slice(db.indexOf("export async function ingestSummary"), db.indexOf("// ---- admin reads"));
  assert.match(ingest, /insert into wellness_summaries \([^)]*workday_hour\)/);
  assert.match(ingest, /p\.workday_started_at/);
});

test("scripts that end a shift clear shift_started_at too, as endDriverShift does (gap 17)", () => {
  const script = read("../../../../scripts/src/set-user-password.ts");
  assert.match(script, /\.set\(\{ isOnShift: false, isAvailable: false, shiftStartedAt: null, updatedAt: now \}\)/);
  // Any script that writes isOnShift on existing driver_profiles rows sets shiftStartedAt too.
  const dir = new URL("../../../../scripts/src/", import.meta.url);
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
    const src = readFileSync(new URL(name, dir), "utf8");
    if (/\.update\(driverProfilesTable\)/.test(src) && /isOnShift:/.test(src)) {
      assert.match(src, /shiftStartedAt:/, name);
    }
  }
});

test("summaries count from the window start: ingest, the offline reason and the admin shift list (gap 1)", () => {
  const db = read("./wellness-db.ts");
  const ingest = db.slice(db.indexOf("export async function ingestSummary"), db.indexOf("// ---- admin reads"));
  assert.match(ingest, /\$\{window\.windowStart\}::timestamptz >= p\.shift_started_at/);
  assert.doesNotMatch(ingest, /windowEnd\}::timestamptz >= p\.shift_started_at/);
  assert.match(ingest, /whyNotStored\(device\.id, device\.driverId, window\.windowStart\)/);
  assert.match(ingest, /!isWindowInShift\(windowStart, profile\.shiftStartedAt\)\) return "offline"/);
  const list = db.slice(db.indexOf("export async function adminWellnessDrivers"), db.indexOf("export interface AdminWellnessHistory"));
  assert.match(list, /\$\{wellnessSummariesTable\.windowStart\} >= \$\{driverProfilesTable\.shiftStartedAt\}/);
});

test("wellness access: granting is admins-only, removal works on any account (gap 23)", () => {
  const db = read("./wellness-db.ts");
  const fn = db.slice(db.indexOf("export async function setWellnessAccess"), db.indexOf("// ---- shapes"));
  assert.match(fn, /if \(canView && target\.role !== "admin" && target\.role !== "superadmin"\) return \{ kind: "not_admin"/);
});

test("set-staff-role clears a wellness grant, audited, whenever the new role is not admin (gap 23)", () => {
  const src = read("../../../../scripts/src/set-staff-role.ts");
  // Superadmin included: otherwise admin -> superadmin -> admin revives the old grant with no new decision.
  assert.match(src, /const clearWellness = role !== "admin" && existing\.canViewWellness;/);
  assert.match(src, /\.where\(eq\(usersTable\.email, email\)\)\.for\("update"\)/, "the row is locked before it is read");
  assert.match(src, /\.\.\.\(clearWellness \? \{ canViewWellness: false \} : \{\}\)/);
  const audit = src.slice(src.indexOf("if (clearWellness) {"), src.indexOf("await trx.delete(refreshTokensTable)"));
  assert.match(audit, /action: "user\.wellness_access_changed"/);
  assert.match(audit, /canViewWellness: false,\s*previous: true,\s*reason: "role_changed"/);
});

test("set-staff-role takes the phones of the account away: the Privacy Notice says that an SOS goes to the office by email", () => {
  const src = read("../../../../scripts/src/set-staff-role.ts");
  assert.match(src, /await trx\s*\.delete\(devicePushTokensTable\)\s*\.where\(eq\(devicePushTokensTable\.userId, existing\.id\)\)/);
});

test("driver wellness routes are e-jeep app routes; admin reads need wellness access", () => {
  const src = read("../routes/wellness.ts");
  for (const path of ["/drivers/me/wellness", "/drivers/me/wellness/consent", "/drivers/me/wellness/link"]) {
    const re = new RegExp(`"${path.replace(/\//g, "\\/")}",\\s*requireAuth,\\s*requireRole\\("driver"\\),\\s*requireDriverApp\\("ejeep-driver"\\)`);
    assert.match(src, re, path);
  }
  // M3: withdrawal works from any driver app (no requireDriverApp on DELETE).
  assert.match(src, /router\.delete\(\s*"\/drivers\/me\/wellness",\s*requireAuth,\s*requireRole\("driver"\),\s*async/);
  // ...and so does the yes/no leftover check the Trike app uses to offer it.
  assert.match(src, /router\.get\(\s*"\/drivers\/me\/wellness\/leftover",\s*requireAuth,\s*requireRole\("driver"\),\s*async/);
  // M1: account deletion locks the consent row right after the driver lock and
  // before the users row, the order ingest uses (consent FOR SHARE, then the
  // 0023 guard's users FOR SHARE), so the two can't deadlock.
  const deletion = read("../routes/account-deletion.ts");
  const driverLock = deletion.indexOf("await withDriverLock(tx,request.userId);");
  const consentLock = deletion.indexOf("await lockWellnessConsentForDeletion(tx,request.userId);");
  const usersLock = deletion.indexOf("tx.select().from(usersTable).where(eq(usersTable.id,request.userId)).for(\"update\")");
  assert.ok(driverLock > 0 && driverLock < consentLock && consentLock < usersLock, "driver lock → consent → users");
  for (const path of ["/admin/wellness/drivers", "/admin/wellness/drivers/:id/history"]) {
    const re = new RegExp(`"${path.replace(/\//g, "\\/")}",\\s*requireAuth,\\s*requireRole\\("admin"\\),\\s*requireWellnessAccess`);
    assert.match(src, re, path);
  }
  // Gap 2: the superadmin writes are rate-limited, after the role check (as POST /auth/admins).
  assert.match(src, /router\.put\(\s*"\/admin\/settings\/wellness",\s*requireAuth,\s*requireRole\("superadmin"\),\s*sensitiveActionLimiter,/);
  assert.match(src, /router\.patch\(\s*"\/admin\/users\/:id\/wellness-access",\s*requireAuth,\s*requireRole\("superadmin"\),\s*sensitiveActionLimiter,/);
});

test("the wellness retention runs under the sweeper lock with a last-run row (A18) and is started at boot", () => {
  const db = read("./wellness-db.ts");
  assert.match(db, /runExclusive\(WELLNESS_RETENTION_JOB/);
  assert.match(db, /sweeperRunsTable/);
  assert.match(read("../index.ts"), /startWellnessRetentionSweeper\(\)/);
});
