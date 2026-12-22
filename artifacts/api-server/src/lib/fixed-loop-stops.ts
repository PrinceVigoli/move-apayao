import { createHash } from "node:crypto";
import { z } from "zod";
import type { FixedLoopStop } from "@workspace/db";
import { manilaDate } from "./manila-time";

/**
 * Admin editing of the e-jeep stop lists (pure rules; the database side is in
 * fixed-loop-stops-db.ts).
 *
 * A stop's `key` is its identity: the same key in both directions means the
 * same physical place. Reservations never store keys, only indexes into the
 * stops their departure copied, which is why a departure with any reservation
 * keeps its old stops (runStopsOutcome).
 */

export const MIN_STOPS = 2;
export const MAX_STOPS = 30;
export const MAX_STOP_NAME = 120;

/**
 * A generous box around Apayao and its neighbours (Pudtol and Luna sit near
 * 18.2-18.35 N, 121.37 E). Its purpose is to catch a pin dropped far away or
 * in the open sea by mistake, not to draw the province boundary.
 */
export const STOP_PIN_BOUNDS = { minLat: 17.5, maxLat: 18.7, minLon: 120.6, maxLon: 121.8 } as const;

export type Direction = "outboundStops" | "returnStops";
const LABEL: Record<Direction, string> = { outboundStops: "Outbound", returnStops: "Return" };

export type StopLists = { outboundStops: FixedLoopStop[]; returnStops: FixedLoopStop[] };

const StopInput = z.object({
  // Existing stops send their key; a new stop omits it and the server makes one.
  key: z.string().max(64).nullish(),
  name: z.string().max(500),
  lat: z.number().finite().nullish(),
  lon: z.number().finite().nullish(),
});
export type StopInput = z.infer<typeof StopInput>;

const stopList = (direction: Direction) => {
  const label = LABEL[direction].toLowerCase();
  return z.array(StopInput)
    .min(MIN_STOPS, `The ${label} direction needs at least ${MIN_STOPS} stops.`)
    .max(MAX_STOPS, `The ${label} direction can have at most ${MAX_STOPS} stops.`);
};

export const UpdateFixedLoopStopsBody = z.object({
  expectedVersion: z.string().min(1).max(128),
  outboundStops: stopList("outboundStops"),
  returnStops: stopList("returnStops"),
});
export type UpdateFixedLoopStopsInput = z.infer<typeof UpdateFixedLoopStopsBody>;

/** One message an admin can act on, from the first problem zod found. */
export function stopsBodyError(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "Check the stops and try again.";
  const [field, index, prop] = issue.path;
  if (field === "expectedVersion") return "Reload the stops and try again (the stops version is missing).";
  if ((field === "outboundStops" || field === "returnStops") && typeof index === "number") {
    const where = `${LABEL[field]} stop ${index + 1}`;
    if (prop === "name") return `${where}: enter a name of at most ${MAX_STOP_NAME} characters.`;
    if (prop === "lat" || prop === "lon") return `${where}: the map pin must be a pair of numbers.`;
    if (prop === "key") return `${where}: the stop key is invalid. Remove it to add the stop as a new one.`;
    return `${where}: each stop needs a name.`;
  }
  if (field === "outboundStops" || field === "returnStops") {
    return issue.code === "too_small" || issue.code === "too_big" ? issue.message : `Send the ${LABEL[field].toLowerCase()} stops as a list.`;
  }
  return "Send the outbound and return stops and the stops version.";
}

const round7 = (value: number) => Math.round(value * 1e7) / 1e7;
const nameKey = (name: string) => name.toLocaleLowerCase("en");
const pinOf = (stop: FixedLoopStop) => (stop.lat == null || stop.lon == null ? null : { lat: stop.lat, lon: stop.lon });
const samePin = (a: FixedLoopStop, b: FixedLoopStop) => {
  const pa = pinOf(a);
  const pb = pinOf(b);
  return pa === null || pb === null ? pa === pb : pa.lat === pb.lat && pa.lon === pb.lon;
};

/** A readable key for a new stop, e.g. "Luna Town Hall" -> "luna_town_hall". */
export function slugKey(name: string): string {
  const slug = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40).replace(/_+$/, "");
  return slug || "stop";
}

function uniqueKey(base: string, taken: Set<string>): string {
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
  taken.add(key);
  return key;
}

/**
 * Content version of the stop lists: the concurrency token the editor sends
 * back. It changes whenever any key, name, order or pin changes, so a save
 * based on stops another admin has since changed is refused (409). No column
 * is needed; returning to identical stops gives the identical version, which
 * is safe because the client then saw exactly what is stored.
 */
export function stopsVersion(stops: StopLists): string {
  const canonical = (list: FixedLoopStop[]) => list.map(s => [s.key, s.name, s.lat ?? null, s.lon ?? null]);
  return createHash("sha256").update(JSON.stringify([canonical(stops.outboundStops), canonical(stops.returnStops)])).digest("hex").slice(0, 32);
}

type Draft = { key: string | null; name: string; lat: number | null; lon: number | null };

/**
 * Validates and normalises an edit against the current stops. Returns the
 * lists to store (every stop with a key) or the first problem as a message.
 *
 * `retiredKeys` are keys that departures (kept or past) still carry but the
 * service lists no longer have. A new stop never takes one, so a key never
 * names two different places across departures.
 */
export function prepareStops(
  current: StopLists,
  input: { outboundStops: StopInput[]; returnStops: StopInput[] },
  retiredKeys: Iterable<string> = [],
): { ok: true; value: StopLists } | { ok: false; error: string } {
  const knownKeys = new Set([...current.outboundStops, ...current.returnStops].map(s => s.key));
  const drafts: Record<Direction, Draft[]> = { outboundStops: [], returnStops: [] };

  for (const direction of ["outboundStops", "returnStops"] as const) {
    const list = input[direction];
    const label = LABEL[direction];
    if (list.length < MIN_STOPS) return { ok: false, error: `The ${label.toLowerCase()} direction needs at least ${MIN_STOPS} stops.` };
    if (list.length > MAX_STOPS) return { ok: false, error: `The ${label.toLowerCase()} direction can have at most ${MAX_STOPS} stops.` };
    for (const [i, stop] of list.entries()) {
      const where = `${label} stop ${i + 1}`;
      const name = stop.name.replace(/\s+/g, " ").trim();
      if (!name) return { ok: false, error: `${where}: enter a name.` };
      if (name.length > MAX_STOP_NAME) return { ok: false, error: `${where}: the name is longer than ${MAX_STOP_NAME} characters.` };
      // eslint-disable-next-line no-control-regex
      if (/[\u0000-\u001f\u007f]/.test(name)) return { ok: false, error: `${where}: the name contains characters that cannot be shown.` };
      const key = stop.key?.trim() || null;
      if (key !== null && !knownKeys.has(key)) return { ok: false, error: `${where} (${name}): unknown stop key "${key}". Remove the key to add it as a new stop.` };
      const hasLat = stop.lat != null;
      const hasLon = stop.lon != null;
      if (hasLat !== hasLon) return { ok: false, error: `${where} (${name}): set both latitude and longitude for the map pin, or clear the pin.` };
      let lat: number | null = null;
      let lon: number | null = null;
      if (hasLat && hasLon) {
        lat = stop.lat!;
        lon = stop.lon!;
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
          return { ok: false, error: `${where} (${name}): the map pin is not a valid latitude and longitude.` };
        }
        const b = STOP_PIN_BOUNDS;
        if (lat < b.minLat || lat > b.maxLat || lon < b.minLon || lon > b.maxLon) {
          return { ok: false, error: `${where} (${name}): the map pin (${lat}, ${lon}) is outside the Apayao service area (latitude ${b.minLat} to ${b.maxLat}, longitude ${b.minLon} to ${b.maxLon}). Check that it was not dropped by mistake.` };
        }
        lat = round7(lat);
        lon = round7(lon);
      }
      drafts[direction].push({ key, name, lat, lon });
    }

    const draftList = drafts[direction];
    for (let i = 1; i < draftList.length; i++) {
      const a = draftList[i - 1]!;
      const b = draftList[i]!;
      if ((a.key !== null && a.key === b.key) || nameKey(a.name) === nameKey(b.name)) {
        return { ok: false, error: `${label} stops ${i} and ${i + 1} are the same stop (${b.name}) twice in a row. Remove one of them.` };
      }
      if (a.lat !== null && b.lat !== null && a.lat === b.lat && a.lon === b.lon) {
        return { ok: false, error: `${label} stops ${i} and ${i + 1} (${a.name}, ${b.name}) have the same map pin. Move one pin or remove the duplicate stop.` };
      }
    }
    const seenKey = new Map<string, number>();
    const seenName = new Map<string, number>();
    for (const [i, d] of draftList.entries()) {
      if (d.key !== null) {
        const first = seenKey.get(d.key);
        if (first !== undefined) return { ok: false, error: `${label} stops ${first + 1} and ${i + 1} are the same stop (${d.name}). A stop can appear only once in each direction.` };
        seenKey.set(d.key, i);
      }
      const firstName = seenName.get(nameKey(d.name));
      if (firstName !== undefined) return { ok: false, error: `${label} stops ${firstName + 1} and ${i + 1} are both named "${d.name}". Give each stop in a direction a different name.` };
      seenName.set(nameKey(d.name), i);
    }
  }

  // New stops get a key. A new stop with exactly the same name and pin as a
  // stop in the other direction is the same place, so it shares that key.
  const taken = new Set([...knownKeys, ...retiredKeys]);
  const signature = (d: Draft) => JSON.stringify([d.name, d.lat, d.lon]);
  const keyBySignature = new Map<string, string>();
  for (const direction of ["outboundStops", "returnStops"] as const) {
    for (const d of drafts[direction]) if (d.key !== null && !keyBySignature.has(signature(d))) keyBySignature.set(signature(d), d.key);
  }
  for (const direction of ["outboundStops", "returnStops"] as const) {
    const usedHere = new Set(drafts[direction].flatMap(d => (d.key === null ? [] : [d.key])));
    for (const d of drafts[direction]) {
      if (d.key !== null) continue;
      const shared = keyBySignature.get(signature(d));
      d.key = shared !== undefined && !usedHere.has(shared) ? shared : uniqueKey(slugKey(d.name), taken);
      keyBySignature.set(signature(d), d.key);
      usedHere.add(d.key);
    }
  }

  const toStop = (d: Draft): FixedLoopStop => (d.lat === null ? { key: d.key!, name: d.name } : { key: d.key!, name: d.name, lat: d.lat, lon: d.lon });
  const value: StopLists = { outboundStops: drafts.outboundStops.map(toStop), returnStops: drafts.returnStops.map(toStop) };

  // The same key in both directions is one physical place: same name and pin.
  const outboundByKey = new Map(value.outboundStops.map(s => [s.key, s]));
  for (const back of value.returnStops) {
    const out = outboundByKey.get(back.key);
    if (!out) continue;
    if (out.name !== back.name) return { ok: false, error: `"${out.name}" (outbound) and "${back.name}" (return) are the same place, so they need the same name. Rename it the same way in both directions.` };
    if (!samePin(out, back)) return { ok: false, error: `${out.name} is the same place in both directions, so its map pin must match. Set the same pin (or clear it) in both directions.` };
  }
  return { ok: true, value };
}

export type RunForStops = { status: string; departureAt: Date; serviceDate: string; reservationCount: number };

/**
 * What a save does to one departure:
 * - "update": scheduled, departs in the future and has no reservation rows of
 *   any status, so it switches to the new stops;
 * - "keep": boarding or on route, has a reservation, or is today's departure
 *   whose time has passed but has not started; it keeps the stops its tickets
 *   and history point at;
 * - "ignore": finished, cancelled, or an earlier day's departure.
 */
export function runStopsOutcome(run: RunForStops, now: Date): "update" | "keep" | "ignore" {
  if (run.status === "boarding" || run.status === "on_route") return "keep";
  if (run.status !== "scheduled") return "ignore";
  if (run.departureAt.getTime() > now.getTime()) return run.reservationCount === 0 ? "update" : "keep";
  return run.serviceDate >= manilaDate(now) ? "keep" : "ignore";
}

export type DepartureCounts = { willUpdate: number; willKeep: number; withReservations: number };

export function countRunOutcomes(runs: RunForStops[], now: Date): DepartureCounts {
  let willUpdate = 0;
  let willKeep = 0;
  let withReservations = 0;
  for (const run of runs) {
    const outcome = runStopsOutcome(run, now);
    if (outcome === "update") willUpdate++;
    if (outcome === "keep") willKeep++;
    if (run.status === "scheduled" && run.departureAt.getTime() > now.getTime() && run.reservationCount > 0) withReservations++;
  }
  return { willUpdate, willKeep, withReservations };
}

export type RunDirection = "to_asc" | "to_pudtol";
/** The service list a departure in this direction copies. */
export const LIST_OF_RUN: Record<RunDirection, Direction> = { to_asc: "outboundStops", to_pudtol: "returnStops" };

/** The totals plus the same counts per direction, so the editor can show only the directions an edit changes. */
export function countRunOutcomesByDirection(runs: Array<RunForStops & { direction: RunDirection }>, now: Date) {
  const of = (direction: Direction) => countRunOutcomes(runs.filter(r => LIST_OF_RUN[r.direction] === direction), now);
  return { ...countRunOutcomes(runs, now), byDirection: { outboundStops: of("outboundStops"), returnStops: of("returnStops") } };
}

/** Whether two stop lists hold the same stops (key, name and pin) in the same order. */
export function sameStops(a: FixedLoopStop[], b: FixedLoopStop[]): boolean {
  const canonical = (list: FixedLoopStop[]) => JSON.stringify(list.map(s => [s.key, s.name, s.lat ?? null, s.lon ?? null]));
  return canonical(a) === canonical(b);
}

/**
 * A booking may name the stops it was made for (pickupKey, dropoffKey). If
 * the departure's stops changed since the app loaded them, the indexes would
 * point at other stops, so the booking is refused instead. Older app builds
 * send no keys and are not checked.
 */
export const STOPS_CHANGED = "STOPS_CHANGED";
export function stopKeysMismatch(stops: FixedLoopStop[], picks: Array<{ index: number; key?: string | null }>): boolean {
  return picks.some(({ index, key }) => key != null && stops[index]?.key !== key);
}
