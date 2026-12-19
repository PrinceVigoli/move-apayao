import { createHash, randomBytes, randomInt } from "node:crypto";
import { z } from "zod";
import { hasProvincialAdminAccess } from "../middlewares/auth";

/**
 * Part 13: opt-in driver wellness monitoring (e-jeep drivers, Garmin watch).
 * Monitoring only: nothing here raises an alert, blocks work or labels a
 * driver. Pure helpers and constants; the database side is wellness-db.ts.
 */

/**
 * The consent note's version (DRAFT 2026-12-18: the project team and the DPO
 * approve the final wording). 2026-12-18 added the anonymous-statistics
 * point; every driver is asked again and sharing pauses until they agree.
 */
export const WELLNESS_CONSENT_VERSION = "2026-12-18";
/** system_settings key of the global switch. No row means off (the default). */
export const WELLNESS_SETTING_KEY = "wellness_monitoring_enabled";
/** Summaries are deleted this many days after they arrive. */
export const WELLNESS_RETENTION_DAYS = 30;
/** The driver's own view and the admin history cover this many hours. */
export const WELLNESS_HISTORY_HOURS = 24;

/** Plausibility (Part 13): 30–220 bpm, a window of at most 10 min, not in the future. */
export const BPM_MIN = 30;
export const BPM_MAX = 220;
export const MAX_WINDOW_MS = 10 * 60_000;
/** At most 10 min at 1 Hz is 600; 10 000 is ample and fits the integer column (M2). */
export const MAX_SAMPLE_COUNT = 10_000;
/**
 * "Not in the future" allows the clock difference C5 leaves uncorrected
 * (`CLOCK_SKEW_TOLERANCE_MS`): larger skews are corrected with `sentAt`.
 */
export const SUMMARY_FUTURE_TOLERANCE_MS = 60_000;

/** A gap of at least this long with no run `on_route` is a break. */
export const BREAK_GAP_MS = 15 * 60_000;

/** Pairing codes: 6 characters, uppercase alphanumeric without 0/O, 1/I/L. */
export const PAIRING_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const PAIRING_CODE_LENGTH = 6;
export const PAIRING_TTL_MS = 10 * 60_000;
/** How often the watch should poll a pairing (it is told in the create response). */
export const PAIRING_POLL_SECONDS = 5;

export const WELLNESS_DEVICE_TOKEN_PREFIX = "movewell_";

// ---- error codes -------------------------------------------------------------

export const WELLNESS_DISABLED = "WELLNESS_DISABLED";
export const WELLNESS_EJEEP_ONLY = "WELLNESS_EJEEP_ONLY";
export const WELLNESS_CONSENT_REQUIRED = "WELLNESS_CONSENT_REQUIRED";
export const WELLNESS_CONSENT_OUTDATED = "WELLNESS_CONSENT_OUTDATED";
export const PAIRING_CODE_INVALID = "PAIRING_CODE_INVALID";
export const WELLNESS_ACCESS_REQUIRED = "WELLNESS_ACCESS_REQUIRED";

/** Why an authenticated summary was not stored (202 `{ stored: false, reason }`). */
export type IngestRejection = "disabled" | "no_consent" | "not_eligible" | "offline" | "implausible" | "duplicate";

// ---- plausibility ------------------------------------------------------------

export interface SummaryWindow {
  windowStart: Date;
  windowEnd: Date;
  avgBpm: number;
  minBpm: number;
  maxBpm: number;
  sampleCount: number;
}

const inBpmRange = (bpm: number) => Number.isFinite(bpm) && bpm >= BPM_MIN && bpm <= BPM_MAX;

/** Part 13 plausibility rules, on server time (`now`). Window times already skew-corrected. */
export function isPlausibleSummary(s: SummaryWindow, now: Date): boolean {
  const start = s.windowStart.getTime();
  const end = s.windowEnd.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  if (end <= start || end - start > MAX_WINDOW_MS) return false;
  if (end > now.getTime() + SUMMARY_FUTURE_TOLERANCE_MS) return false;
  if (!inBpmRange(s.minBpm) || !inBpmRange(s.maxBpm) || !inBpmRange(s.avgBpm)) return false;
  if (s.minBpm > s.maxBpm || s.avgBpm < s.minBpm || s.avgBpm > s.maxBpm) return false;
  return Number.isInteger(s.sampleCount) && s.sampleCount >= 1 && s.sampleCount <= MAX_SAMPLE_COUNT;
}

/**
 * Collection is promised only while the driver is online (privacy notice,
 * spec "only while online"), so the whole window must lie inside the shift:
 * it may not start before `shiftStartedAt`, even if it ends after. The ingest
 * INSERT … SELECT and the admin "this shift" list apply the same rule in SQL.
 */
export function isWindowInShift(windowStart: Date, shiftStartedAt: Date | null): boolean {
  return shiftStartedAt !== null && windowStart.getTime() >= shiftStartedAt.getTime();
}

/** The last working-day hour; it stands for "6th and later". */
export const WORKDAY_HOUR_MAX = 6;
const HOUR_MS = 60 * 60_000;

/**
 * Wellness statistics: the hour of the driver's working day a window starts
 * in, `floor((windowStart − workdayStartedAt) / 1 h) + 1`, capped at 6
 * ("6th and later"). Null when the working-day start is unknown or after the
 * window. The ingest INSERT … SELECT computes the same in SQL (workday_hour).
 */
export function workdayHour(windowStart: Date, workdayStartedAt: Date | null): number | null {
  if (workdayStartedAt === null) return null;
  const elapsed = windowStart.getTime() - workdayStartedAt.getTime();
  if (!Number.isFinite(elapsed) || elapsed < 0) return null;
  return Math.min(WORKDAY_HOUR_MAX, Math.floor(elapsed / HOUR_MS) + 1);
}

/** The watch's summary body (`POST /wellness/summaries`). Semantics: isPlausibleSummary. */
export const WellnessSummaryBody = z
  .object({
    windowStart: z.coerce.date(),
    windowEnd: z.coerce.date(),
    avgBpm: z.number(),
    minBpm: z.number(),
    maxBpm: z.number(),
    // M2: bounded here so a huge value is a 400, never a cast error (500) whose
    // logged parameters would include the bpm values.
    sampleCount: z.number().int().max(MAX_SAMPLE_COUNT),
    /** The watch's clock when it sent the body (C5); optional. */
    sentAt: z.coerce.date().optional(),
  })
  .strict()
  .refine((b) => !Number.isNaN(b.windowStart.getTime()) && !Number.isNaN(b.windowEnd.getTime()), "Invalid window time")
  .refine((b) => b.sentAt === undefined || !Number.isNaN(b.sentAt.getTime()), "Invalid sentAt");

export type WellnessSummaryInput = z.infer<typeof WellnessSummaryBody>;

// ---- driving times -----------------------------------------------------------

export interface RunInterval {
  start: Date;
  /** null while the run is still on route. */
  end: Date | null;
}

export interface DrivingTimes {
  /** Minutes since the driver went online; null off shift. */
  onShiftMinutes: number | null;
  /**
   * Minutes since the last gap of at least 15 minutes with no run on route
   * (back-to-back legs are continuous). The shift start counts as the end of
   * a break; 0 while the driver is in such a gap now. Null off shift.
   */
  sinceLastBreakMinutes: number | null;
}

const minutes = (ms: number) => Math.max(0, Math.floor(ms / 60_000));

/** Part 13 "On shift" and "Since last break", from the shift start and the runs' on-route intervals. */
export function drivingTimes(shiftStartedAt: Date | null, runIntervals: readonly RunInterval[], now: Date): DrivingTimes {
  if (!shiftStartedAt) return { onShiftMinutes: null, sinceLastBreakMinutes: null };
  const shift = shiftStartedAt.getTime();
  const nowMs = now.getTime();
  const legs = runIntervals
    .map((r) => ({ start: Math.max(r.start.getTime(), shift), end: Math.min(r.end?.getTime() ?? nowMs, nowMs) }))
    .filter((r) => r.start <= nowMs && r.end >= r.start)
    .sort((a, b) => a.start - b.start);

  let blockStart = shift;
  let lastEnd = shift;
  for (const leg of legs) {
    if (leg.start - lastEnd >= BREAK_GAP_MS) blockStart = leg.start;
    lastEnd = Math.max(lastEnd, leg.end);
  }
  const onBreakNow = nowMs - lastEnd >= BREAK_GAP_MS;
  return {
    onShiftMinutes: minutes(nowMs - shift),
    sinceLastBreakMinutes: onBreakNow ? 0 : minutes(nowMs - blockStart),
  };
}

// ---- pairing codes, secrets, tokens -----------------------------------------

/** A fresh pairing code, uniform over the alphabet (crypto randomInt). */
export function newPairingCode(): string {
  let code = "";
  for (let i = 0; i < PAIRING_CODE_LENGTH; i++) code += PAIRING_CODE_ALPHABET[randomInt(PAIRING_CODE_ALPHABET.length)];
  return code;
}

const PAIRING_CODE_FORMAT = new RegExp(`^[${PAIRING_CODE_ALPHABET}]{${PAIRING_CODE_LENGTH}}$`);

export function isPairingCodeFormat(value: unknown): value is string {
  return typeof value === "string" && PAIRING_CODE_FORMAT.test(value);
}

/** What the driver typed: upper case, spaces and dashes removed. Lookalikes are not guessed. */
export function normalisePairingCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, "");
}

/** SHA-256 hex. Pairing codes, poll secrets and device tokens are stored only this way. */
export function hashWellnessSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

const SECRET_FORMAT = /^[A-Za-z0-9_-]{43}$/;

/** 32 random bytes, unpadded base64url (43 characters). */
export function newPollSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function isPollSecretFormat(value: unknown): value is string {
  return typeof value === "string" && SECRET_FORMAT.test(value);
}

/** The watch's device token (the lib/device-auth.ts pattern, its own prefix). */
export function newWellnessDeviceToken(): string {
  return `${WELLNESS_DEVICE_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export function isWellnessDeviceTokenFormat(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith(WELLNESS_DEVICE_TOKEN_PREFIX) &&
    SECRET_FORMAT.test(value.slice(WELLNESS_DEVICE_TOKEN_PREFIX.length))
  );
}

/** `Authorization: Device <token>` → the token, or null if absent or malformed. */
export function readWellnessDeviceAuthorization(header: string | undefined): string | null {
  const match = /^Device\s+(\S+)$/i.exec(header?.trim() ?? "");
  const token = match?.[1] ?? null;
  return isWellnessDeviceTokenFormat(token) ? token : null;
}

/** Rate-limit key for ingest: a shortened hash, so the raw token never reaches Redis. */
export function wellnessIngestRateKey(token: string): string {
  return `wellness:${hashWellnessSecret(token).slice(0, 32)}`;
}

// ---- access and consent -----------------------------------------------------

/**
 * Wellness access (Part 13): a superadmin always; an admin only when a
 * superadmin granted `users.can_view_wellness`. Never a municipal admin,
 * developer or anyone else, whatever the column says.
 */
export function hasWellnessAccess(user: { role: string; canViewWellness?: boolean | null }): boolean {
  if (!hasProvincialAdminAccess(user.role)) return false;
  return user.role === "superadmin" || user.canViewWellness === true;
}

/** An active consent of the current version or later (rule 25: stored >= bundled). */
export function consentIsCurrent(consent: { withdrawnAt: Date | null; consentVersion: string } | null | undefined): boolean {
  return !!consent && consent.withdrawnAt === null && consent.consentVersion >= WELLNESS_CONSENT_VERSION;
}
