import { z } from "zod";

/**
 * Part 15 pre-shift self-check: the checklist (one source for the server,
 * both driver apps and the dashboard) and the pure rules around it. Database
 * work lives in lib/shift-check-db.ts.
 *
 * Owner decision 2026-12-23: drivers never need the check. Nothing on the
 * server (going online, dispatch, accept, walk-ups, the terminal queue,
 * e-jeep run control) depends on it, and a failed attempt changes nothing.
 * An attempt an installed app still sends is stored as a record, and the
 * dashboard history stays.
 *
 * "Today" is always the server's Manila date (rule 10, A11); a client never
 * sends the date.
 */

export type ShiftCheckGroup = "fitness" | "vehicle";

export const SHIFT_CHECK_GROUPS = [
  { id: "fitness", label: "Fit to drive" },
  { id: "vehicle", label: "Vehicle" },
] as const satisfies ReadonlyArray<{ id: ShiftCheckGroup; label: string }>;

export const SHIFT_CHECK_ITEMS = [
  { id: "rested", group: "fitness", label: "I slept enough and feel rested." },
  { id: "well", group: "fitness", label: "I feel well enough to drive safely." },
  {
    id: "no_alcohol",
    group: "fitness",
    label: "I have not had alcohol, or any drug or medicine that makes me drowsy, in the last 12 hours.",
  },
  { id: "licence", group: "fitness", label: "I have my driver's licence with me." },
  { id: "brakes_lights", group: "vehicle", label: "Brakes, lights and horn work." },
  { id: "tyres", group: "vehicle", label: "Tyres look OK — no flats or damage." },
  { id: "battery", group: "vehicle", label: "The battery is charged enough for my shift." },
  { id: "no_warnings", group: "vehicle", label: "No warning lights, smoke or unusual noises." },
] as const satisfies ReadonlyArray<{ id: string; group: ShiftCheckGroup; label: string }>;

export type ShiftCheckItemId = (typeof SHIFT_CHECK_ITEMS)[number]["id"];

const ITEM_IDS: readonly string[] = SHIFT_CHECK_ITEMS.map((item) => item.id);

export const SHIFT_CHECK_NOTE_MAX = 300;

/**
 * POST /drivers/me/shift-check body. `answers` is validated by
 * `evaluateCheck` (so a missing or unknown item gets its own message), the
 * note is trimmed and empty becomes null, and `clientRequestId` makes a
 * double tap or retry return the stored attempt (C18, rule 6).
 */
export const ShiftCheckBody = z.object({
  answers: z.unknown(),
  note: z
    .string()
    .trim()
    .max(SHIFT_CHECK_NOTE_MAX)
    .nullish()
    .transform((note) => (note ? note : null)),
  clientRequestId: z.string().trim().min(8).max(120),
});

export type CheckEvaluation =
  | { ok: true; passed: boolean; failedItems: ShiftCheckItemId[] }
  | { ok: false; error: string; missingItems: string[]; unknownItems: string[] };

/**
 * Every item must be answered with a boolean (nothing is pre-selected), and
 * no other key is allowed. Passed only when every answer is Yes; failed
 * items are listed in checklist order.
 */
export function evaluateCheck(answers: unknown): CheckEvaluation {
  if (answers === null || typeof answers !== "object" || Array.isArray(answers)) {
    return { ok: false, error: "Answer every item of the check.", missingItems: [...ITEM_IDS], unknownItems: [] };
  }
  const record = answers as Record<string, unknown>;
  const unknownItems = Object.keys(record).filter((key) => !ITEM_IDS.includes(key));
  const missingItems = ITEM_IDS.filter((id) => typeof record[id] !== "boolean");
  if (unknownItems.length > 0 || missingItems.length > 0) {
    return {
      ok: false,
      error: unknownItems.length > 0 ? "The check has an unknown item." : "Answer every item of the check.",
      missingItems,
      unknownItems,
    };
  }
  const failedItems = SHIFT_CHECK_ITEMS.filter((item) => record[item.id] === false).map((item) => item.id);
  return { ok: true, passed: failedItems.length === 0, failedItems };
}

export interface CheckAttempt {
  passed: boolean;
  checkedAt: Date;
}

/** The latest attempt by time (ties: the later one in the list). */
function latestAttempt<T extends CheckAttempt>(attempts: readonly T[]): T | null {
  let latest: T | null = null;
  for (const attempt of attempts) {
    if (!latest || attempt.checkedAt.getTime() >= latest.checkedAt.getTime()) latest = attempt;
  }
  return latest;
}

export type DayCheckStatus = "passed" | "failed" | "failed_then_passed" | "not_done";

/**
 * A driver's day for the dashboard. The latest attempt decides (M3): it
 * failed → "Failed"; it passed after an earlier failure → "Failed then
 * passed"; otherwise "Passed".
 */
export function dayCheckStatus(attempts: readonly CheckAttempt[]): DayCheckStatus {
  const latest = latestAttempt(attempts);
  if (!latest) return "not_done";
  if (!latest.passed) return "failed";
  return attempts.some((a) => !a.passed) ? "failed_then_passed" : "passed";
}

export interface DayAttempt extends CheckAttempt {
  failedItems: readonly string[];
  note: string | null;
}

export interface DaySummary {
  status: DayCheckStatus;
  lastCheckedAt: Date | null;
  /** Every item failed in any attempt that day, in checklist order. */
  failedItems: string[];
  /** The latest non-empty note that day. */
  note: string | null;
  attempts: number;
}

export function summariseDay(attempts: readonly DayAttempt[]): DaySummary {
  const sorted = [...attempts].sort((a, b) => a.checkedAt.getTime() - b.checkedAt.getTime());
  const failed = new Set(sorted.flatMap((a) => a.failedItems));
  const latestNote = [...sorted].reverse().find((a) => a.note)?.note ?? null;
  return {
    status: dayCheckStatus(sorted),
    lastCheckedAt: sorted.at(-1)?.checkedAt ?? null,
    failedItems: [
      ...ITEM_IDS.filter((id) => failed.has(id)),
      ...[...failed].filter((id) => !ITEM_IDS.includes(id)),
    ],
    note: latestNote,
    attempts: sorted.length,
  };
}
