/**
 * Pure rules for the driver earnings screens (Part 18, Task 47): the Trike
 * earnings breakdown and the E-Jeep "My work" summary. Kept free of React
 * Native imports so it can be unit tested with node:test.
 *
 * Money arrives from the server in pesos (GET /drivers/me/earnings); it is
 * rounded to centavos here for display only. Days are Manila days (UTC+8, no
 * DST); weeks run Monday to Sunday, which the server works out for the named
 * periods, so only Custom sends dates.
 */
import { isOfflineFailure } from "./offline-errors";

/** The server's label for a walk-up trip's fare (Task 46, C9). */
export const WALK_UP_FARE_LABEL = "Walk-up fare (entered by you)";

/** Custom ranges are limited to 92 days, matching the server. */
export const CUSTOM_MAX_DAYS = 92;

/** Trips fetched per page of the trip list. */
export const TRIPS_PAGE_SIZE = 50;

export type PeriodKey = "today" | "week" | "month" | "custom";

export const PERIOD_CHIPS: readonly { key: PeriodKey; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "week", label: "This week" },
  { key: "month", label: "This month" },
  { key: "custom", label: "Custom" },
];

export type PeriodSelection =
  | { period: "today" | "week" | "month" }
  | { period: "custom"; from: string; to: string };

// --- Manila days ----------------------------------------------------------------

const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Today's date (YYYY-MM-DD) in Manila. */
export function manilaToday(nowMs: number = Date.now()): string {
  return new Date(nowMs + MANILA_OFFSET_MS).toISOString().slice(0, 10);
}

/** The Manila date of an ISO timestamp (a trip's completedAt). */
export function manilaDateOfIso(iso: string): string {
  return manilaToday(Date.parse(iso));
}

/**
 * The day a trip happened, for the Trips list: "Tue, Dec 22", plus the year
 * when it isn't this year ("Sun, Jun 1, 2025"). A timestamp that doesn't
 * parse shows "—" instead of throwing (manilaDateOfIso would).
 */
export function tripListDay(iso: string, nowMs: number = Date.now()): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  const sameYear = manilaToday(ms).slice(0, 4) === manilaToday(nowMs).slice(0, 4);
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" as const }),
  }).format(new Date(ms));
}

function dayMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

/** A real calendar date in YYYY-MM-DD form (rejects 2026-02-30). */
export function isIsoDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const ms = dayMs(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function addDays(date: string, days: number): string {
  return new Date(dayMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Days from `from` to `to`, both included. */
export function daysInclusive(from: string, to: string): number {
  return Math.round((dayMs(to) - dayMs(from)) / DAY_MS) + 1;
}

/**
 * Makes a custom range the server accepts: in order, ending no later than
 * `today`, at most CUSTOM_MAX_DAYS long (the end is kept, the start moves).
 * Null when either date is not a real date.
 */
export function clampCustomRange(
  from: string,
  to: string,
  today: string,
  maxDays: number = CUSTOM_MAX_DAYS,
): { from: string; to: string; adjusted: boolean } | null {
  if (!isIsoDate(from) || !isIsoDate(to) || !isIsoDate(today)) return null;
  let a = from;
  let b = to;
  if (a > b) [a, b] = [b, a];
  if (b > today) b = today;
  if (a > today) a = today;
  if (daysInclusive(a, b) > maxDays) a = addDays(b, -(maxDays - 1));
  return { from: a, to: b, adjusted: a !== from || b !== to };
}

/** What Custom starts with: the last 7 days. */
export function defaultCustomRange(today: string): { from: string; to: string } {
  return { from: addDays(today, -6), to: today };
}

// --- Query params ---------------------------------------------------------------

export function workSummaryParams(sel: PeriodSelection): {
  period: PeriodKey;
  from?: string;
  to?: string;
} {
  return sel.period === "custom"
    ? { period: "custom", from: sel.from, to: sel.to }
    : { period: sel.period };
}

export function earningsQueryParams(
  sel: PeriodSelection,
  offset = 0,
): { period: PeriodKey; from?: string; to?: string; offset?: number; limit: number } {
  return {
    ...workSummaryParams(sel),
    ...(offset > 0 ? { offset } : {}),
    limit: TRIPS_PAGE_SIZE,
  };
}

// --- Range picker ---------------------------------------------------------------

export interface RangeDraft {
  from: string | null;
  to: string | null;
}

/** First tap starts a range, the second ends it; a third starts over. */
export function applyRangeTap(draft: RangeDraft, day: string): RangeDraft {
  if (!draft.from || draft.to) return { from: day, to: null };
  return day < draft.from ? { from: day, to: draft.from } : { from: draft.from, to: day };
}

/** Weeks of a month (Monday first), each 7 cells; null pads the edges. */
export function monthGrid(year: number, month: number): (string | null)[][] {
  const first = Date.UTC(year, month - 1, 1);
  const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lead = (new Date(first).getUTCDay() + 6) % 7; // Monday = 0
  const cells: (string | null)[] = Array(lead).fill(null);
  for (let d = 0; d < count; d++) {
    cells.push(new Date(first + d * DAY_MS).toISOString().slice(0, 10));
  }
  while (cells.length % 7) cells.push(null);
  const weeks: (string | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

// --- Formatting -----------------------------------------------------------------

function toCentavos(pesos: number): number {
  const c = Math.round(pesos * 100);
  return Object.is(c, -0) ? 0 : c;
}

function groupThousands(int: string): string {
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function plainAmount(centavos: number): string {
  const abs = Math.abs(centavos);
  return `${groupThousands(String(Math.floor(abs / 100)))}.${String(abs % 100).padStart(2, "0")}`;
}

/** "₱1,234.50"; a negative line (rounding) reads "−₱0.40". */
export function formatPeso(pesos: number): string {
  const c = toCentavos(pesos);
  return `${c < 0 ? "−" : ""}₱${plainAmount(c)}`;
}

/**
 * A fare or total on a tile, button or pill: "₱67", or "₱67.50" when it is not
 * whole; "--" when it is not known (never ₱0).
 */
export function pesoText(pesos: number | null | undefined): string {
  if (pesos == null) return "--";
  return formatPeso(pesos).replace(/\.00$/, "");
}

/** Screen-reader text for an amount: "246.50 pesos", "minus 0.40 pesos". */
export function pesoA11yLabel(pesos: number): string {
  const c = toCentavos(pesos);
  return `${c < 0 ? "minus " : ""}${plainAmount(c)} ${Math.abs(c) === 100 ? "peso" : "pesos"}`;
}

/** "5.3 km" (one decimal). */
export function formatKm(km: number): string {
  const tenths = Math.round(km * 10);
  const abs = Math.abs(tenths);
  return `${groupThousands(String(Math.floor(abs / 10)))}.${abs % 10} km`;
}

function splitMinutes(minutes: number): { h: number; m: number } {
  const total = Math.max(0, Math.round(minutes));
  return { h: Math.floor(total / 60), m: total % 60 };
}

/** "2 h 30 min", "45 min", "1 h"; null stays null (not recorded: hide it). */
export function minutesLabel(minutes: number | null | undefined): string | null {
  if (minutes == null) return null;
  const { h, m } = splitMinutes(minutes);
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export function minutesA11yLabel(minutes: number | null | undefined): string | null {
  if (minutes == null) return null;
  const { h, m } = splitMinutes(minutes);
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (h === 0) return unit(m, "minute");
  return m === 0 ? unit(h, "hour") : `${unit(h, "hour")} ${unit(m, "minute")}`;
}

// --- Lines and stats ------------------------------------------------------------

export interface BreakdownLike {
  base: number;
  distance: number;
  /** The part of `distance` for the way to the pickup. A server before release 2 does not send it. */
  pickupDistance?: number;
  extraPassengers: number;
  rounding: number;
  minimumTopUp: number;
  unexplained: number;
}

export interface MoneyLine {
  key: keyof BreakdownLike | "tripDistance" | "walkUpFare";
  label: string;
  amount: number;
}

function isZeroPesos(pesos: number): boolean {
  return toCentavos(pesos) === 0;
}

/**
 * The lines that explain a fare. Base fare and Distance always show; Distance
 * is two lines when the fare also pays for the way to the pickup.
 * Extra passengers, Minimum fare top-up and Rounding are hidden when 0; "Other"
 * (the part the fare policy cannot explain) shows only when it is not 0.
 */
export function breakdownLines(b: BreakdownLike): MoneyLine[] {
  const lines: MoneyLine[] = [{ key: "base", label: "Base fare", amount: b.base }];
  const toPickup = b.pickupDistance ?? 0;
  if (isZeroPesos(toPickup)) lines.push({ key: "distance", label: "Distance", amount: b.distance });
  else {
    lines.push({ key: "pickupDistance", label: "Driver to pickup", amount: toPickup });
    const trip = (toCentavos(b.distance) - toCentavos(toPickup)) / 100;
    lines.push({ key: "tripDistance", label: "Trip distance", amount: trip });
  }
  if (!isZeroPesos(b.extraPassengers)) lines.push({ key: "extraPassengers", label: "Extra passengers", amount: b.extraPassengers });
  if (!isZeroPesos(b.minimumTopUp)) lines.push({ key: "minimumTopUp", label: "Minimum fare top-up", amount: b.minimumTopUp });
  if (!isZeroPesos(b.rounding)) lines.push({ key: "rounding", label: "Rounding", amount: b.rounding });
  if (!isZeroPesos(b.unexplained)) lines.push({ key: "unexplained", label: "Other", amount: b.unexplained });
  return lines;
}

/** The period's lines; walk-up cash is its own line so the lines add up to the total. */
export function totalsLines(t: BreakdownLike & { walkUps: number; walkUpFare: number }): MoneyLine[] {
  const lines = breakdownLines(t);
  if (t.walkUps > 0 || !isZeroPesos(t.walkUpFare)) {
    lines.push({ key: "walkUpFare", label: "Walk-up fares (entered by you)", amount: t.walkUpFare });
  }
  return lines;
}

export interface StatItem {
  key: string;
  label: string;
  value: string;
  a11y: string;
}

export function earningsStats(t: {
  trips: number;
  km: number;
  passengers: number;
  onlineMinutes: number | null;
}): StatItem[] {
  const stats: StatItem[] = [
    { key: "trips", label: "Trips", value: String(t.trips), a11y: `${t.trips} trips` },
    { key: "km", label: "Km driven", value: formatKm(t.km), a11y: `${formatKm(t.km).replace(" km", "")} kilometres driven` },
    { key: "passengers", label: "Passengers", value: String(t.passengers), a11y: `${t.passengers} passengers` },
  ];
  const online = minutesLabel(t.onlineMinutes);
  if (online !== null) {
    stats.push({
      key: "online",
      label: "Hours online",
      value: online,
      a11y: `${minutesA11yLabel(t.onlineMinutes)} online`,
    });
  }
  return stats;
}

export function workSummaryStats(w: {
  runs: number;
  km: number;
  passengers: number;
  activeMinutes: number;
}): StatItem[] {
  return [
    { key: "runs", label: "Trips", value: String(w.runs), a11y: `${w.runs} ${w.runs === 1 ? "trip" : "trips"}` },
    { key: "km", label: "Km driven", value: formatKm(w.km), a11y: `${formatKm(w.km).replace(" km", "")} kilometres driven` },
    { key: "passengers", label: "Passengers", value: String(w.passengers), a11y: `${w.passengers} passengers` },
    {
      key: "active",
      label: "Time on trips",
      value: minutesLabel(w.activeMinutes) ?? "0 min",
      a11y: `${minutesA11yLabel(w.activeMinutes) ?? "0 minutes"} on trips`,
    },
  ];
}

/** Km counts only measured distance; say how many were left out. */
export function unmeasuredCaveat(count: number): string | null {
  if (count <= 0) return null;
  return count === 1
    ? "1 trip had no measured distance and is not counted in km."
    : `${count} trips had no measured distance and are not counted in km.`;
}

/** Trip ids are unique only together with their source. */
export function tripKey(t: { source: string; id: number }): string {
  return `${t.source}:${t.id}`;
}

// --- Errors ---------------------------------------------------------------------

export type EarningsErrorKind = "wrong_app" | "bad_request" | "offline" | "other";

interface ErrorLike {
  status?: number;
  data?: { code?: unknown; error?: unknown } | null;
}

export function classifyEarningsError(err: unknown): EarningsErrorKind {
  const e = (err ?? {}) as ErrorLike;
  if (e.status === 403 && e.data?.code === "WRONG_SERVICE_APP") return "wrong_app";
  if (e.status === 400) return "bad_request";
  if (isOfflineFailure(err)) return "offline";
  return "other";
}

/** React Query `retry`: never for answers that won't change (400/401/403). */
export function retryEarnings(failureCount: number, err: unknown): boolean {
  const status = (err as ErrorLike | null)?.status;
  if (status === 400 || status === 401 || status === 403) return false;
  return failureCount < 2;
}
