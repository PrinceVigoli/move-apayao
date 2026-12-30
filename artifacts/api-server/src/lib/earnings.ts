/**
 * Driver earnings (pure). Two parts:
 *
 * - `mergeEarningDays`: the old 30-day daily totals behind
 *   GET /analytics/earnings (kept for older app builds).
 * - Part 18 (Task 46): the per-trip fare breakdown, the Trike earnings
 *   aggregation and the E-Jeep work summary behind GET /drivers/me/earnings,
 *   GET /drivers/me/work-summary and their admin variants.
 *
 * Money is summed in integer centavos and km in integer metres, so every
 * total equals the sum of its rows exactly (Task 28 A15 lesson); pesos and km
 * are only produced at the edge. Fares are cash collected by the driver:
 * there is no commission, fee, payout or wallet here (Part 18).
 */
import { chargedKm, extraPassengerSeats, rawFare, type FarePolicyParts } from "./fare";
import { manilaDate, manilaDayRange, manilaMonthRange, manilaWeekRange, parseManilaRange, type ManilaRange } from "./manila-time";

export interface SourceDay {
  date: string;
  count: number;
  total: number;
}

export interface EarningDay {
  date: string;
  /** App trips plus walk-ups. */
  tripCount: number;
  /** Fares of app trips plus walk-up fares. */
  totalEarnings: number;
  avgFare: number;
  walkUpCount: number;
  walkUpEarnings: number;
}

const centavos = (value: number) => Math.round(value * 100) / 100;

/** Merges per-day app-trip and walk-up totals, ordered by date. */
export function mergeEarningDays(app: readonly SourceDay[], walkUps: readonly SourceDay[]): EarningDay[] {
  const days = new Map<string, EarningDay>();
  const day = (date: string) => {
    let entry = days.get(date);
    if (!entry) {
      entry = { date, tripCount: 0, totalEarnings: 0, avgFare: 0, walkUpCount: 0, walkUpEarnings: 0 };
      days.set(date, entry);
    }
    return entry;
  };
  for (const row of app) {
    const entry = day(row.date);
    entry.tripCount += row.count;
    entry.totalEarnings += Number(row.total);
  }
  for (const row of walkUps) {
    const entry = day(row.date);
    entry.tripCount += row.count;
    entry.totalEarnings += Number(row.total);
    entry.walkUpCount += row.count;
    entry.walkUpEarnings += Number(row.total);
  }
  return [...days.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((entry) => ({
      ...entry,
      totalEarnings: centavos(entry.totalEarnings),
      walkUpEarnings: centavos(entry.walkUpEarnings),
      avgFare: entry.tripCount > 0 ? centavos(entry.totalEarnings / entry.tripCount) : 0,
    }));
}

// ---------------------------------------------------------------------------
// Units

/** Pesos to integer centavos. */
export const toCentavos = (pesos: number): number => Math.round(pesos * 100);
const toPesos = (c: number): number => c / 100;
const toMetres = (km: number): number => Math.round(km * 1000);
const toKm = (m: number): number => m / 1000;

// ---------------------------------------------------------------------------
// Fare breakdown (Part 18, C7)

export interface BreakdownTrip {
  /** trips.fare_amount, the cash the passenger paid. */
  fareAmount: number | null;
  /** trips.distance_km: the route km the fare was quoted on (C8), not km driven. */
  distanceKm: number | null;
  /** trips.pickup_leg_km: the driver's road to the pickup that the fare also covers; null before release 2. */
  pickupLegKm: number | null;
  passengerCount: number;
}

/**
 * Where a trip's fare came from. The parts always add up to `total`
 * (`trips.fare_amount`):
 * - base, distance (charged km x per-km fare: the driver's road to the pickup
 *   plus the trip), extraPassengers;
 * - rounding: `estimateFare` rounds to whole pesos, shown as its own line
 *   (Part 22 C7 ruling; the app hides it when 0);
 * - minimumTopUp: `max(0, minimum - round(raw))`;
 * - unexplained: whatever the trip's own policy can't explain (the fare was
 *   set by hand, or the trip has no policy). Never rescaled into the parts.
 *
 * `pickupDistance` is not one more part: it is how much of `distance` is the
 * driver's road to the pickup. Old apps add up a fixed list of lines, so
 * `distance` keeps covering both roads.
 */
export interface FareBreakdown {
  base: number;
  distance: number;
  pickupDistance: number;
  extraPassengers: number;
  rounding: number;
  minimumTopUp: number;
  unexplained: number;
  total: number;
}

/** `fareBreakdown` in integer centavos. */
export function fareBreakdownCentavos(trip: BreakdownTrip, policy: FarePolicyParts | null): FareBreakdown {
  const total = toCentavos(trip.fareAmount ?? 0);
  if (!policy) {
    return { base: 0, distance: 0, pickupDistance: 0, extraPassengers: 0, rounding: 0, minimumTopUp: 0, unexplained: total, total };
  }
  const km = chargedKm(trip);
  const base = toCentavos(policy.baseFare);
  const distance = toCentavos(km * policy.perKmFare);
  const pickupDistance = toCentavos((trip.pickupLegKm ?? 0) * policy.perKmFare);
  const extraPassengers = toCentavos(extraPassengerSeats(trip.passengerCount) * policy.extraPassengerFare);
  // The same expression estimateFare rounds, so the lines mirror it exactly.
  const roundedCentavos = Math.round(rawFare(km, trip.passengerCount, policy)) * 100;
  const rounding = roundedCentavos - (base + distance + extraPassengers);
  const minimumTopUp = Math.max(0, toCentavos(policy.minimumFare) - roundedCentavos);
  const explained = roundedCentavos + minimumTopUp;
  return { base, distance, pickupDistance, extraPassengers, rounding, minimumTopUp, unexplained: total - explained, total };
}

/**
 * Part 18 `fareBreakdown(trip, policy)`, in pesos. `policy` is the trip's own
 * `fare_policy_id` row. A trip stored with a null `fare_policy_id` was priced
 * by the in-code default, so the loader (earnings-db.ts) passes the frozen
 * LEGACY_DEFAULT_FARE_POLICY for it (Task 46 I1 ruling). Called with `null`,
 * this stays pure: the whole fare is `unexplained`.
 */
export function fareBreakdown(trip: BreakdownTrip, policy: FarePolicyParts | null): FareBreakdown {
  return breakdownToPesos(fareBreakdownCentavos(trip, policy));
}

function breakdownToPesos(c: FareBreakdown): FareBreakdown {
  return {
    base: toPesos(c.base),
    distance: toPesos(c.distance),
    pickupDistance: toPesos(c.pickupDistance),
    extraPassengers: toPesos(c.extraPassengers),
    rounding: toPesos(c.rounding),
    minimumTopUp: toPesos(c.minimumTopUp),
    unexplained: toPesos(c.unexplained),
    total: toPesos(c.total),
  };
}

// ---------------------------------------------------------------------------
// Periods (Manila days; a week runs Monday to Sunday)

export const EARNINGS_PERIODS = ["today", "week", "month", "custom"] as const;
export type EarningsPeriod = (typeof EARNINGS_PERIODS)[number];

/** Longest custom range, in days (Part 18: the app's custom picker is limited to 92 days). */
export const EARNINGS_MAX_DAYS = 92;

export type ResolvedPeriod = { ok: true; period: EarningsPeriod; range: ManilaRange } | { ok: false; error: string };

/**
 * `?period=today|week|month|custom&from&to`. today, week and month come from
 * the server clock in Manila, never from the client (rule 10). Custom needs
 * real `from`/`to` dates, at most 92 days, `to` not after today. No period
 * means today.
 */
export function resolveEarningsPeriod(
  query: { period?: unknown; from?: unknown; to?: unknown },
  now: Date = new Date(),
): ResolvedPeriod {
  const period = query.period ?? "today";
  if (typeof period !== "string" || !(EARNINGS_PERIODS as readonly string[]).includes(period)) {
    return { ok: false, error: "period must be today, week, month or custom" };
  }
  const today = manilaDate(now);
  switch (period as EarningsPeriod) {
    case "today":
      return { ok: true, period: "today", range: manilaDayRange(today) };
    case "week":
      return { ok: true, period: "week", range: manilaWeekRange(today) };
    case "month":
      return { ok: true, period: "month", range: manilaMonthRange(today) };
    case "custom": {
      const parsed = parseManilaRange(query.from, query.to, { maxDays: EARNINGS_MAX_DAYS, now });
      return parsed.ok ? { ok: true, period: "custom", range: parsed.range } : parsed;
    }
  }
}

// ---------------------------------------------------------------------------
// Measured km (C8)

/**
 * Sources whose km were measured on the road (GPS trail or OSRM road match,
 * Part 24). `no_gps` and route estimates are never "km driven".
 */
export const MEASURED_DISTANCE_SOURCES = ["gps", "gps_partial", "osrm_match", "osrm_partial"] as const;

/** Measured km, or null when the distance was not measured. */
export function measuredKm(km: number | null | undefined, source: string | null | undefined): number | null {
  if (km == null || source == null) return null;
  return (MEASURED_DISTANCE_SOURCES as readonly string[]).includes(source) ? km : null;
}

// ---------------------------------------------------------------------------
// Trike earnings (GET /drivers/me/earnings, GET /admin/drivers/:id/earnings)

export const CASH_FARE_LABEL = "Cash collected";
/** C9: walk-ups have no breakdown; the driver typed the fare. */
export const WALK_UP_FARE_LABEL = "Walk-up fare (entered by you)";

/** Trips per page; the totals always cover the whole period. */
export const EARNINGS_TRIP_PAGE_MAX = 200;

/** A completed app trip with its own fare policy row (null if none). */
export interface AppTripRow {
  id: number;
  completedAt: Date;
  pickupAddress: string | null;
  dropoffAddress: string | null;
  distanceKm: number | null;
  pickupLegKm: number | null;
  travelledKm: number | null;
  travelledKmSource: string | null;
  passengerCount: number;
  fareAmount: number | null;
  policy: FarePolicyParts | null;
}

/** A completed walk-up trip. */
export interface WalkUpRow {
  id: number;
  endedAt: Date;
  distanceM: number | null;
  distanceSource: string | null;
  passengerCount: number;
  fare: number | null;
}

export interface EarningsTrip {
  id: number;
  source: "app" | "walk_up";
  completedAt: string;
  pickupLabel: string | null;
  dropoffLabel: string | null;
  /** Route km the fare was quoted on (app trips only; C8 "Route distance"). */
  routeKm: number | null;
  /** Road km from the driver to the pickup that the fare covers; null when it has none. */
  pickupKm: number | null;
  /** Measured km driven, or null when unmeasured. */
  km: number | null;
  kmMeasured: boolean;
  passengers: number;
  fare: number;
  fareLabel: string;
  breakdown: FareBreakdown | null;
}

export interface EarningsTotals {
  /** App trips plus walk-ups. */
  trips: number;
  walkUps: number;
  /** All cash collected: app fares plus walk-up fares. */
  fare: number;
  /** Breakdown lines, summed over app trips. With walkUpFare they add up to `fare`. */
  base: number;
  distance: number;
  /** How much of `distance` is the drivers' road to the pickup; already inside it. */
  pickupDistance: number;
  extraPassengers: number;
  rounding: number;
  minimumTopUp: number;
  unexplained: number;
  walkUpFare: number;
  /** Measured km only. */
  km: number;
  /** Trips (app or walk-up) with no measured km. */
  unmeasuredTrips: number;
  passengers: number;
  /** Null: availability sessions are not recorded (Part 18: no tracking added for this). */
  onlineMinutes: number | null;
}

export interface EarningsDay {
  date: string;
  trips: number;
  fare: number;
  km: number;
}

export interface EarningsResult {
  period: { from: string; to: string };
  totals: EarningsTotals;
  /** Days with at least one trip, newest first. */
  byDay: EarningsDay[];
  /** Newest first, one page. */
  trips: EarningsTrip[];
  tripsTotal: number;
  nextOffset: number | null;
}

interface Line {
  row: EarningsTrip;
  at: number;
  date: string;
  fareC: number;
  metres: number | null;
  parts: FareBreakdown | null;
}

const BREAKDOWN_KEYS = ["base", "distance", "pickupDistance", "extraPassengers", "rounding", "minimumTopUp", "unexplained"] as const;

export function buildEarnings(input: {
  range: ManilaRange;
  appTrips: readonly AppTripRow[];
  walkUps: readonly WalkUpRow[];
  onlineMinutes?: number | null;
  offset?: number;
  limit?: number;
  /** For the admin of a town, who never reads where a passenger got in or off. */
  hidePlaces?: boolean;
}): EarningsResult {
  const lines: Line[] = [];
  for (const t of input.appTrips) {
    const parts = fareBreakdownCentavos(
      { fareAmount: t.fareAmount, distanceKm: t.distanceKm, pickupLegKm: t.pickupLegKm, passengerCount: t.passengerCount },
      t.policy,
    );
    const km = measuredKm(t.travelledKm, t.travelledKmSource);
    const metres = km == null ? null : toMetres(km);
    lines.push({
      at: t.completedAt.getTime(),
      date: manilaDate(t.completedAt),
      fareC: parts.total,
      metres,
      parts,
      row: {
        id: t.id,
        source: "app",
        completedAt: t.completedAt.toISOString(),
        pickupLabel: input.hidePlaces ? null : t.pickupAddress,
        dropoffLabel: input.hidePlaces ? null : t.dropoffAddress,
        routeKm: t.distanceKm,
        pickupKm: t.pickupLegKm,
        km: metres == null ? null : toKm(metres),
        kmMeasured: metres != null,
        passengers: t.passengerCount,
        fare: toPesos(parts.total),
        fareLabel: CASH_FARE_LABEL,
        breakdown: breakdownToPesos(parts),
      },
    });
  }
  for (const w of input.walkUps) {
    const fareC = toCentavos(w.fare ?? 0);
    const km = measuredKm(w.distanceM == null ? null : w.distanceM / 1000, w.distanceSource);
    const metres = km == null ? null : toMetres(km);
    lines.push({
      at: w.endedAt.getTime(),
      date: manilaDate(w.endedAt),
      fareC,
      metres,
      parts: null,
      row: {
        id: w.id,
        source: "walk_up",
        completedAt: w.endedAt.toISOString(),
        pickupLabel: null,
        dropoffLabel: null,
        routeKm: null,
        pickupKm: null,
        km: metres == null ? null : toKm(metres),
        kmMeasured: metres != null,
        passengers: w.passengerCount,
        fare: toPesos(fareC),
        fareLabel: WALK_UP_FARE_LABEL,
        breakdown: null,
      },
    });
  }
  // Newest first; ties by source then id, so pages are stable.
  lines.sort((a, b) => b.at - a.at || a.row.source.localeCompare(b.row.source) || b.row.id - a.row.id);

  const sums = { base: 0, distance: 0, pickupDistance: 0, extraPassengers: 0, rounding: 0, minimumTopUp: 0, unexplained: 0 };
  let fareC = 0;
  let walkUpC = 0;
  let walkUps = 0;
  let metres = 0;
  let unmeasured = 0;
  let passengers = 0;
  const days = new Map<string, { trips: number; fareC: number; metres: number }>();
  for (const line of lines) {
    fareC += line.fareC;
    passengers += line.row.passengers;
    if (line.parts) {
      for (const key of BREAKDOWN_KEYS) sums[key] += line.parts[key];
    } else {
      walkUps += 1;
      walkUpC += line.fareC;
    }
    if (line.metres == null) unmeasured += 1;
    else metres += line.metres;
    const day = days.get(line.date) ?? { trips: 0, fareC: 0, metres: 0 };
    day.trips += 1;
    day.fareC += line.fareC;
    day.metres += line.metres ?? 0;
    days.set(line.date, day);
  }

  const offset = Math.max(0, Math.floor(input.offset ?? 0));
  const limit = Math.min(EARNINGS_TRIP_PAGE_MAX, Math.max(1, Math.floor(input.limit ?? EARNINGS_TRIP_PAGE_MAX)));
  const page = lines.slice(offset, offset + limit).map((l) => l.row);
  return {
    period: { from: input.range.startDate, to: input.range.endDate },
    totals: {
      trips: lines.length,
      walkUps,
      fare: toPesos(fareC),
      base: toPesos(sums.base),
      distance: toPesos(sums.distance),
      pickupDistance: toPesos(sums.pickupDistance),
      extraPassengers: toPesos(sums.extraPassengers),
      rounding: toPesos(sums.rounding),
      minimumTopUp: toPesos(sums.minimumTopUp),
      unexplained: toPesos(sums.unexplained),
      walkUpFare: toPesos(walkUpC),
      km: toKm(metres),
      unmeasuredTrips: unmeasured,
      passengers,
      onlineMinutes: input.onlineMinutes ?? null,
    },
    byDay: [...days.entries()]
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([date, d]) => ({ date, trips: d.trips, fare: toPesos(d.fareC), km: toKm(d.metres) })),
    trips: page,
    tripsTotal: lines.length,
    nextOffset: offset + limit < lines.length ? offset + limit : null,
  };
}

// ---------------------------------------------------------------------------
// E-jeep work summary (GET /drivers/me/work-summary). No pesos: e-jeep
// reservations store no fare (Part 18).

/** A completed fixed-loop run driven by the driver. */
export interface RunRow {
  id: number;
  startedAt: Date | null;
  endedAt: Date;
  /** runs.distance_km, measured (C8). */
  distanceKm: number | null;
  distanceSource: string | null;
}

/** One fixed_loop_places row of a completed reservation (one per segment). */
export interface PlaceRow {
  reservationId: number;
  placeType: string;
  placeNumber: number;
}

/**
 * C10: passengers are places (seats and standing), counted once per
 * reservation however many segments they span. Walk-ins already are
 * reservations (source 'walk_in'), so they are not added again.
 */
export function passengersForReservations(rows: readonly PlaceRow[]): number {
  return new Set(rows.map((r) => `${r.reservationId}:${r.placeType}:${r.placeNumber}`)).size;
}

export interface WorkSummaryDay {
  date: string;
  runs: number;
  km: number;
  passengers: number;
  activeMinutes: number;
}

export interface WorkSummaryResult {
  period: { from: string; to: string };
  runs: number;
  /** Measured km only. */
  km: number;
  unmeasuredRuns: number;
  passengers: number;
  /** Minutes from each run's start to its end. */
  activeMinutes: number;
  /** Days with at least one run, newest first. */
  byDay: WorkSummaryDay[];
}

export function buildWorkSummary(input: {
  range: ManilaRange;
  runs: readonly RunRow[];
  places: readonly (PlaceRow & { runId: number })[];
}): WorkSummaryResult {
  const placesByRun = new Map<number, PlaceRow[]>();
  for (const p of input.places) {
    const list = placesByRun.get(p.runId) ?? [];
    list.push(p);
    placesByRun.set(p.runId, list);
  }
  let metres = 0;
  let unmeasured = 0;
  let passengers = 0;
  let minutes = 0;
  const days = new Map<string, { runs: number; metres: number; passengers: number; minutes: number }>();
  for (const run of input.runs) {
    const km = measuredKm(run.distanceKm, run.distanceSource);
    const m = km == null ? 0 : toMetres(km);
    if (km == null) unmeasured += 1;
    const people = passengersForReservations(placesByRun.get(run.id) ?? []);
    const active = run.startedAt
      ? Math.max(0, Math.round((run.endedAt.getTime() - run.startedAt.getTime()) / 60_000))
      : 0;
    metres += m;
    passengers += people;
    minutes += active;
    const date = manilaDate(run.endedAt);
    const day = days.get(date) ?? { runs: 0, metres: 0, passengers: 0, minutes: 0 };
    day.runs += 1;
    day.metres += m;
    day.passengers += people;
    day.minutes += active;
    days.set(date, day);
  }
  return {
    period: { from: input.range.startDate, to: input.range.endDate },
    runs: input.runs.length,
    km: toKm(metres),
    unmeasuredRuns: unmeasured,
    passengers,
    activeMinutes: minutes,
    byDay: [...days.entries()]
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([date, d]) => ({ date, runs: d.runs, km: toKm(d.metres), passengers: d.passengers, activeMinutes: d.minutes })),
  };
}
