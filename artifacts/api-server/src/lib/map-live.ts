import { and, asc, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { db, driverProfilesTable, fixedLoopRunsTable as runs, usersTable } from "@workspace/db";
import { eligibleDriver } from "./driver-eligibility";
import { directionLabels, isFresh } from "./etrike";
import { readLiveState } from "./etrike-live";
import { activeEtrikeRoutes, loadLiveEtrikeDrivers, loadStopsByRoute } from "./etrike-routes-db";
import { ensureRuns, loadService, pickupOpen, published, vehicleNow, type FixedRun } from "./fixed-loop";
import { runLoad } from "./fixed-loop-hops";
import { vehicleOnLine, type JourneyRun } from "./fixed-loop-pickups";
import { SEATED_CAPACITY, STANDING_CAPACITY } from "./fixed-loop-schedule";
import { DISPATCH_LOCATION_FRESH_MS } from "./freshness";
import { logger } from "./logger";
import { addDays, manilaDate } from "./manila-time";
import { decodeLine, HOP_RADIUS_M, lineForRun, type LinePoint, type StopLine } from "./road-line";
import { firstNameOf } from "./trip-share";

/**
 * The vehicles online now, for the passenger's home map (release 2, contract
 * 4.3). It is the same for every passenger and asked for every 10 seconds, so
 * it carries only what the pins need: a driver's first name, never the full
 * name or the photo. The three services are read apart, and one that cannot be
 * read is named in `unavailable`.
 */

type Service = NonNullable<Awaited<ReturnType<typeof loadService>>>["service"];

// ── E-jeep ──────────────────────────────────────────────────────────────────

/**
 * The stop the e-jeep comes to next. A stop with a map pin is behind or ahead
 * by where the e-jeep is on its road; near one, and at a stop without a pin,
 * the driver's "Arrived" decides.
 */
export function nextStopName(run: JourneyRun, line: StopLine | null, at: LinePoint): string | null {
  const reached = run.currentStopIndex;
  const path = run.status === "on_route" && line ? decodeLine(line.polyline) : null;
  const vehicleM = path && vehicleOnLine(path, line!, reached, at);
  /** Metres still to go; 0 when that is not known. */
  const toGo = run.stops.map((_, i) => (vehicleM !== null && line!.stopPinned[i] ? line!.stopMeasuresM[i]! - vehicleM : 0));
  const passed = toGo.map((metres) => metres < -HOP_RADIUS_M).lastIndexOf(true);
  return run.stops.find((_, i) => i > passed && (i > reached || toGo[i]! > HOP_RADIUS_M))?.name ?? null;
}

async function ejeepVehicle(service: Service, location: LinePoint & { capturedAt: Date }, run: FixedRun | null) {
  return {
    id: service.vehicleId,
    unitLabel: service.unitLabel,
    lat: location.lat,
    lon: location.lon,
    capturedAt: location.capturedAt,
    runId: run?.id ?? null,
    direction: run?.direction ?? null,
    status: run?.status ?? "between_trips",
    nextStopName: run && nextStopName(run, lineForRun(service, run), location),
    placesFree: run && (await runLoad(db, run)).placesFree,
    capacity: SEATED_CAPACITY + STANDING_CAPACITY,
  };
}

/** The first trip that has not left yet and still takes bookings, a late one too: today's, or tomorrow's after the last one. */
export async function nextDeparture(service: Service, now: Date) {
  const today = manilaDate(now);
  for (const date of [today, addDays(today, 1)]) {
    await ensureRuns(service, date);
    const waiting = await db.select().from(runs)
      .where(and(eq(runs.serviceId, service.id), eq(runs.serviceDate, date), inArray(runs.status, ["scheduled", "boarding"])))
      .orderBy(asc(runs.departureAt));
    const run = waiting.find((trip) => pickupOpen(trip, now.getTime()));
    if (run) {
      return {
        runId: run.id, departureAt: run.departureAt.toISOString(), direction: run.direction,
        fromStopName: run.stops[0]!.name, toStopName: run.stops.at(-1)!.name,
      };
    }
  }
  return null;
}

async function ejeepNow() {
  const row = await loadService();
  if (!row || !published(row)) return { vehicles: [], next: null };
  const { location, activeRun } = await vehicleNow(row);
  // A trip of an earlier day that the driver forgot to end takes nobody any more: the next one counts.
  const run = activeRun && pickupOpen(activeRun) ? activeRun : null;
  return {
    vehicles: location ? [await ejeepVehicle(row.service, location, run)] : [],
    next: await nextDeparture(row.service, new Date()),
  };
}

// ── E-trikes ────────────────────────────────────────────────────────────────

async function etrikesNow() {
  const nowMs = Date.now();
  const routes = new Map((await activeEtrikeRoutes()).map((route) => [route.id, route]));
  const drivers = await loadLiveEtrikeDrivers([...routes.keys()], nowMs);
  const stopsOf = await loadStopsByRoute(db, [...new Set(drivers.map((driver) => driver.routeId))]);
  return Promise.all(drivers.map(async ({ vehicleId, routeId, driverId, plateNumber, lat, lon, capturedAt }) => {
    const route = routes.get(routeId)!;
    const stops = stopsOf.get(routeId) ?? [];
    const { progress, full } = await readLiveState(driverId);
    const sure = progress && !progress.unsure && !isFresh(progress, route, stops, nowMs);
    return {
      id: vehicleId, routeId, routeName: route.name, plateNumber, lat, lon, capturedAt, full,
      directionLabel: sure ? directionLabels(stops).get(progress.lastStopId!)! : null,
    };
  }));
}

// ── C-trikes ────────────────────────────────────────────────────────────────

/** More pins than this help nobody. */
const MAX_CTRIKES = 200;

const ctrikePin = {
  driverId: driverProfilesTable.userId,
  fullName: usersTable.fullName,
  plateNumber: driverProfilesTable.plateNumber,
  vehicleColor: driverProfilesTable.vehicleColor,
  rating: driverProfilesTable.rating,
  totalTrips: driverProfilesTable.totalTrips,
  lat: driverProfilesTable.currentLat,
  lon: driverProfilesTable.currentLon,
  capturedAt: driverProfilesTable.lastLocationAt,
};

/** As in /drivers/nearby: the first name, and "new driver" for the number of trips. */
function ctrikeView<T extends { fullName: string | null; totalTrips: number }>({ fullName, totalTrips, ...rest }: T) {
  return { ...rest, firstName: firstNameOf(fullName), isNewDriver: totalTrips === 0 };
}

/** The c-trikes that a passenger can book now. */
const bookable = () => and(eligibleDriver({ classes: ["ctrike"] })!, isNotNull(driverProfilesTable.currentLat), isNotNull(driverProfilesTable.currentLon));

async function ctrikesNow() {
  const rows = await db.select(ctrikePin).from(driverProfilesTable).innerJoin(usersTable, eq(usersTable.id, driverProfilesTable.userId))
    .where(bookable()).orderBy(desc(driverProfilesTable.lastLocationAt)).limit(MAX_CTRIKES);
  return rows.map(ctrikeView);
}

/** One c-trike with its photo, which is too big for the list; null when it is not online any more. */
export async function loadMapCtrike(driverId: string) {
  const [row] = await db.select({ ...ctrikePin, vehicleType: driverProfilesTable.vehicleType, avatarUrl: usersTable.avatarUrl })
    .from(driverProfilesTable).innerJoin(usersTable, eq(usersTable.id, driverProfilesTable.userId))
    .where(and(eq(driverProfilesTable.userId, driverId), bookable()));
  return row ? ctrikeView(row) : null;
}

// ── The answer ──────────────────────────────────────────────────────────────

export const MAP_PARTS = { ejeep: ejeepNow, etrikes: etrikesNow, ctrikes: ctrikesNow };

const online = <V>(vehicles: V[]) => ({ online: vehicles.length, vehicles });

export async function buildMapLive(parts: typeof MAP_PARTS = MAP_PARTS) {
  const generatedAt = new Date().toISOString();
  const read = <T>(name: keyof typeof MAP_PARTS, load: () => Promise<T>) => load().catch((err: unknown) => {
    logger.error({ err, part: name }, "Live map: one part could not be read");
    return null;
  });
  const [ejeep, etrikes, ctrikes] = await Promise.all([
    read("ejeep", parts.ejeep), read("etrikes", parts.etrikes), read("ctrikes", parts.ctrikes),
  ]);
  return {
    generatedAt,
    staleAfterSeconds: DISPATCH_LOCATION_FRESH_MS / 1000,
    ejeep: online(ejeep?.vehicles ?? []),
    etrikes: online(etrikes ?? []),
    ctrikes: online(ctrikes ?? []),
    nextEjeepDeparture: ejeep?.next ?? null,
    unavailable: Object.entries({ ejeep, etrikes, ctrikes }).filter(([, part]) => part === null).map(([name]) => name),
  };
}

/** Everyone who asks within `ms` of the last build gets that one. A build that failed is not kept. */
export function shareFor<T>(ms: number, build: () => Promise<T>, clock: () => number = Date.now): () => Promise<T> {
  let last: { at: number; answer: Promise<T> } | null = null;
  return () => {
    const now = clock();
    if (last && now >= last.at && now - last.at < ms) return last.answer;
    const mine = { at: now, answer: build() };
    last = mine;
    mine.answer.catch(() => { if (last === mine) last = null; });
    return mine.answer;
  };
}

/** Built once for all passengers who ask within 3 seconds. */
export const currentMapLive = shareFor(3_000, buildMapLive);
