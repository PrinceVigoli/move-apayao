import { and, asc, eq, gte, inArray, isNull, lt, ne, or } from "drizzle-orm";
import { db, auditLogsTable, driverProfilesTable, fixedLoopPlacesTable as places, fixedLoopReservationsTable as reservations, fixedLoopRunsTable as runs, fixedLoopServicesTable as services, loopVehiclesTable, usersTable } from "@workspace/db";
import { takenAtTheEnd } from "./ejeep-people";
import { BOOKING_DAYS, dailyDepartures, FIXED_LOOP_KEY, SEATED_CAPACITY, STANDING_CAPACITY, validBookingDate } from "./fixed-loop-schedule";
import { getBestDriverLocations } from "./vehicles";
import { receiptSnapshotFields } from "./receipt";
import { STOPS_CHANGED, stopKeysMismatch } from "./fixed-loop-stops";
import { lineForRun } from "./road-line";
import { addDays, manilaDate } from "./manila-time";

export type FixedRun = typeof runs.$inferSelect;
type Service = typeof services.$inferSelect;
/** The service's two roads; every answer that shows a trip says whether a point on its road can be chosen. */
export type RoadLines = Pick<Service, "outboundLine" | "returnLine">;
export type Reservation = typeof reservations.$inferSelect;
export type Allocation = typeof places.$inferSelect;
export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Reader = Pick<typeof db, "select">;
export class FixedLoopError extends Error {
  /** `code` and the `extra` fields, when set, are sent with the message so the apps can key on them. */
  constructor(public status: number, message: string, public code?: string, public extra?: Record<string, unknown>) { super(message); }
}
export const stopsChanged = () => new FixedLoopError(409, "The stops for this departure changed. Check your pickup and drop-off again.", STOPS_CHANGED);

/** People can be on board, or get on, now. */
export const isRunActive = (run: Pick<FixedRun, "status">) => run.status === "boarding" || run.status === "on_route";

export async function loadService() {
  const [row] = await db.select({ service: services, driverId: loopVehiclesTable.driverId, active: usersTable.isActive, role: usersTable.role, approval: driverProfilesTable.approvalStatus, serviceClass: driverProfilesTable.serviceClass, onShift: driverProfilesTable.isOnShift })
    .from(services).innerJoin(loopVehiclesTable, eq(services.vehicleId, loopVehiclesTable.id))
    .innerJoin(usersTable, eq(loopVehiclesTable.driverId, usersTable.id))
    .innerJoin(driverProfilesTable, eq(usersTable.id, driverProfilesTable.userId))
    .where(eq(services.key, FIXED_LOOP_KEY)).limit(1);
  return row ?? null;
}

/** Why this account may not drive the e-jeep; null when it may. One rule for passengers, the office and the switch. */
export function operatorProblem(driver: { active: boolean; role: string; approval: string | null; serviceClass: string | null }): "account_off" | "not_approved" | "other_vehicle" | null {
  if (!driver.active) return "account_off";
  if (driver.role !== "driver" || driver.approval !== "approved") return "not_approved";
  return driver.serviceClass === "ejeep" ? null : "other_vehicle";
}

/** Who drives this vehicle now, also when they may not. */
export async function operatorOf(reader: Reader, vehicleId: number) {
  const [row] = await reader.select({
    driverId: loopVehiclesTable.driverId, driverSince: loopVehiclesTable.driverSince, name: usersTable.fullName, phone: usersTable.phone,
    active: usersTable.isActive, role: usersTable.role, approval: driverProfilesTable.approvalStatus, serviceClass: driverProfilesTable.serviceClass,
    onShift: driverProfilesTable.isOnShift, shiftStartedAt: driverProfilesTable.shiftStartedAt,
  }).from(loopVehiclesTable).innerJoin(usersTable, eq(loopVehiclesTable.driverId, usersTable.id))
    .leftJoin(driverProfilesTable, eq(driverProfilesTable.userId, usersTable.id))
    .where(eq(loopVehiclesTable.id, vehicleId));
  return { ...row!, problem: operatorProblem(row!) };
}

export function published(row: Awaited<ReturnType<typeof loadService>>) {
  return !!row && row.service.enabled && operatorProblem(row) === null;
}

/** Where the e-jeep is, when its driver is on shift and the position is under 3 minutes old, and the trip it is on. */
export async function vehicleNow({ service, driverId }: NonNullable<Awaited<ReturnType<typeof loadService>>>) {
  const location = (await getBestDriverLocations([driverId])).get(driverId);
  const fresh = location && location.isOnShift && location.capturedAt.getTime() >= Date.now() - 3 * 60_000;
  const [activeRun] = await db.select().from(runs).where(and(eq(runs.serviceId, service.id), inArray(runs.status, ["boarding", "on_route"]))).limit(1);
  return { location: fresh ? location : null, activeRun: activeRun ?? null };
}

export async function serviceResponse() {
  const row = await loadService();
  if (!published(row) || !row) return { service: null };
  const { location, activeRun } = await vehicleNow(row);
  return { service: {
    id: row.service.id, name: row.service.name, vehicleId: row.service.vehicleId, unitLabel: row.service.unitLabel,
    seatedCapacity: SEATED_CAPACITY, standingCapacity: STANDING_CAPACITY, bookingDays: BOOKING_DAYS,
    outboundStops: row.service.outboundStops, returnStops: row.service.returnStops,
    vehicleStatus: activeRun?.status ?? (row.onShift ? "scheduled" : "off_duty"),
    location: location ? { lat: location.lat, lon: location.lon, updatedAt: location.capturedAt.toISOString() } : null,
    activeRun: activeRun ? runResponse(activeRun, row.service) : null,
  } };
}

/** The planned trips of a day, with the stops of now. */
export const departuresOf = (service: Service, date: string) => dailyDepartures(date).map(leg => ({
  ...leg, serviceId: service.id, vehicleId: service.vehicleId, unitLabel: service.unitLabel, serviceDate: date,
  stops: leg.direction === "to_asc" ? service.outboundStops : service.returnStops,
}));

/** Makes the trips of a day that has none yet. None while the e-jeep is switched off. */
export async function ensureRuns(service: Service, date: string) {
  if (!validBookingDate(date)) throw new FixedLoopError(400, "Choose a date within the next seven days in Philippine time.");
  const existing = await db.select({ id: runs.id }).from(runs).where(and(eq(runs.serviceId, service.id), eq(runs.serviceDate, date)));
  if (existing.length >= 16) return;
  // New runs copy the service's stops as committed now, read under a share
  // lock: an admin stop edit (lib/fixed-loop-stops-db.ts holds the service row
  // FOR UPDATE) either commits first and these runs copy the new stops, or
  // waits for this insert and then sees and switches these runs.
  await db.transaction(async tx => {
    const [current] = await tx.select().from(services).where(eq(services.id, service.id)).for("share");
    if (!current?.enabled) return;
    await tx.insert(runs).values(departuresOf(current, date)).onConflictDoNothing({ target: [runs.serviceId, runs.departureAt] });
  });
}

export async function roadLinesOf(serviceId: number): Promise<RoadLines> {
  const [lines] = await db.select({ outboundLine: services.outboundLine, returnLine: services.returnLine }).from(services).where(eq(services.id, serviceId));
  return lines ?? { outboundLine: null, returnLine: null };
}

/**
 * A departure over this late that never started is not coming any more. It must
 * equal LATE_KEPT_MS in artifacts/driver/lib/ejeep-home.ts, or people book a
 * trip that the driver does not see (fixed-loop-late.test.ts compares them).
 */
export const LATE_DEPARTURE_MS = 20 * 60_000;

/** Whether `/fixed-loop/pickups` takes bookings for this trip: also while it is boarding or running, but not when the driver forgot to end it yesterday. */
export function pickupOpen(run: FixedRun, nowMs = Date.now()): boolean {
  return validBookingDate(run.serviceDate) && (isRunActive(run) || (run.status === "scheduled" && run.departureAt.getTime() >= nowMs - LATE_DEPARTURE_MS));
}

export function runResponse(run: FixedRun, roads: RoadLines) {
  return {
    id: run.id, serviceDate: run.serviceDate, direction: run.direction, unitLabel: run.unitLabel,
    departureAt: run.departureAt.toISOString(), arrivalAt: run.arrivalAt.toISOString(),
    stops: run.stops, status: run.status, currentStopIndex: run.currentStopIndex,
    bookingOpen: ["scheduled", "boarding"].includes(run.status) && run.departureAt.getTime() > Date.now(),
    pickupOpen: pickupOpen(run), hasRoadLine: lineForRun(roads, run) !== null,
    distanceKm: run.distanceKm ?? null, distanceSource: run.distanceSource ?? null,
  };
}

export function assertJourney(run: FixedRun, pickupIndex: number, dropoffIndex: number) {
  if (pickupIndex < 0 || dropoffIndex <= pickupIndex || dropoffIndex >= run.stops.length) {
    throw new FixedLoopError(400, "Choose pickup and drop-off stops in this trip's travel order.");
  }
}

export async function availablePlaces(reader: Reader, run: FixedRun, pickupIndex: number, dropoffIndex: number) {
  assertJourney(run, pickupIndex, dropoffIndex);
  const occupied = await reader.select().from(places).where(and(eq(places.runId, run.id), isNull(places.releasedAt), gte(places.segment, pickupIndex), lt(places.segment, dropoffIndex)));
  const usedSeats = new Set(occupied.filter(p => p.placeType === "seated").map(p => p.placeNumber));
  const usedStanding = new Set(occupied.filter(p => p.placeType === "standing").map(p => p.placeNumber));
  return {
    availableSeats: Array.from({ length: SEATED_CAPACITY }, (_, i) => i + 1).filter(n => !usedSeats.has(n)),
    availableStanding: Array.from({ length: STANDING_CAPACITY }, (_, i) => i + 1).filter(n => !usedStanding.has(n)),
  };
}

export type Place = { type: string; number: number };
export const samePlace = (a: Place, b: Place) => a.type === b.type && a.number === b.number;

/** The places people on board are in. A rider the driver has not counted off yet keeps theirs past their own drop-off stop, where it is not booked any more. */
export async function placesAboard(reader: Pick<typeof db, "selectDistinct">, runId: number): Promise<Place[]> {
  return reader.selectDistinct({ type: places.placeType, number: places.placeNumber }).from(places)
    .innerJoin(reservations, eq(reservations.id, places.reservationId))
    .where(and(eq(places.runId, runId), eq(reservations.status, "boarded"), isNull(places.releasedAt)));
}

type Side = "pickup" | "dropoff";
type Places = Pick<Reservation, "pickupIndex" | "dropoffIndex" | "pickupKind" | "dropoffKind">;

/** The stretch of road the place is on; for a stop, the one its seat is held for next to it. */
const segmentOf = (reservation: Places, side: Side) => side === "pickup" ? reservation.pickupIndex : reservation.dropoffIndex - 1;

/**
 * Where someone gets on or off, in words. A point on the road is named after
 * the nearest stops that have a map pin: where the others are is not known.
 */
export function placeLabel(stops: FixedRun["stops"], reservation: Places, side: Side): string {
  const kind = reservation[`${side}Kind`];
  if (kind === "tell_driver") return "Anywhere (passenger tells the driver)";
  if (kind === "stop") return stops[reservation[`${side}Index`]]!.name;
  const next = segmentOf(reservation, side) + 1;
  const hasPin = (stop: FixedRun["stops"][number]) => stop.lat != null && stop.lon != null;
  const before = stops.slice(0, next).filter(hasPin).at(-1);
  const after = stops.slice(next).find(hasPin);
  if (before && after) return `Between ${before.name} and ${after.name}`;
  return before ? `After ${before.name}` : after ? `Before ${after.name}` : "On the route";
}

/** The ride in one line, for the question how it was. Where someone got off who only told the driver is not known. */
export function rideTitle(stops: FixedRun["stops"], ride: Places): string {
  const inLine = (side: Side) => {
    const label = placeLabel(stops, ride, side);
    return ride[`${side}Kind`] === "stop" ? label : label.charAt(0).toLowerCase() + label.slice(1);
  };
  if (ride.dropoffKind !== "tell_driver") return `E-jeep: ${placeLabel(stops, ride, "pickup")} to ${inLine("dropoff")}`;
  return `E-jeep: got on ${ride.pickupKind === "stop" ? "at " : ""}${inLine("pickup")}`;
}

function routePlace(run: FixedRun, reservation: Reservation, side: Side) {
  const kind = reservation[`${side}Kind`] as "stop" | "spot" | "tell_driver";
  const place = kind === "stop" ? run.stops[reservation[`${side}Index`]] : { lat: reservation[`${side}Lat`], lon: reservation[`${side}Lon`] };
  return {
    kind, lat: place?.lat ?? null, lon: place?.lon ?? null, label: placeLabel(run.stops, reservation, side),
    segment: kind === "tell_driver" ? null : segmentOf(reservation, side),
  };
}

/** The place numbers in some place rows, seats and standing. */
export function placeNumbers(allocations: Allocation[]) {
  const numbers = (type: string) => [...new Set(allocations.filter(p => p.placeType === type).map(p => p.placeNumber))].sort((a,b) => a-b);
  return { seats: numbers("seated"), standing: numbers("standing") };
}

/** The passenger can still take the booking back: until they are on board, also on a running trip. */
export const canCancel = (reservation: Reservation, run: FixedRun) => reservation.status === "confirmed" && (run.status === "scheduled" || isRunActive(run));

export function ticketResponse(reservation: Reservation, run: FixedRun, roads: RoadLines, allocations: Allocation[], passengerName?: string | null) {
  const pickup = routePlace(run, reservation, "pickup");
  const dropoff = routePlace(run, reservation, "dropoff");
  // While a group is on board: the places of those who have not got off yet.
  const { seats, standing } = placeNumbers(reservation.status === "boarded" ? allocations.filter(p => p.releasedAt === null) : allocations);
  // Whoever still waited when a trip could not go on has lost it like any cancelled one, and the installed app only knows that word.
  const runStatus = run.status === "completed" && takenAtTheEnd(reservation, run) ? "cancelled" : run.status;
  return {
    id: reservation.id, reference: `PL-${String(reservation.id).padStart(6, "0")}`, run: runResponse({ ...run, status: runStatus }, roads),
    pickupIndex: reservation.pickupIndex, dropoffIndex: reservation.dropoffIndex,
    // Installed apps show these two as they are.
    pickupName: pickup.label, dropoffName: dropoff.label, pickup, dropoff, seats, standing,
    status: reservation.status, source: reservation.source, createdAt: reservation.createdAt.toISOString(),
    // Part 23: the passenger's optional cancel reason (code only; details stay with the office).
    cancelReasonCode: reservation.cancelReasonCode ?? null,
    canCancel: canCancel(reservation, run), boardedAt: reservation.boardedAt?.toISOString() ?? null, noShowSource: reservation.noShowSource,
    ...(passengerName !== undefined ? { passengerName } : {}),
  };
}

/** The code tells the driver app that this server knows the tap: a 404 without one is an old server. */
const departureNotFound = () => new FixedLoopError(404, "Departure not found.", "RUN_NOT_FOUND");

export async function lockRun(tx: Transaction, id: number) {
  const [run] = await tx.select().from(runs).where(eq(runs.id, id)).for("update");
  if (!run) throw departureNotFound();
  return run;
}

export async function getRun(id: number, reader: Reader = db) {
  const [run] = await reader.select().from(runs).where(eq(runs.id, id));
  if (!run) throw departureNotFound();
  return run;
}

/** Answers since when this driver has the e-jeep; null: from the start, or an admin asks. */
export async function requireOperator(user: { id: string; role: string }, run: Pick<FixedRun, "vehicleId">, reader: Reader = db): Promise<Date | null> {
  if (user.role === "admin" || user.role === "superadmin") return null;
  const [assignment] = await reader.select({ driverId: loopVehiclesTable.driverId, driverSince: loopVehiclesTable.driverSince, approval: driverProfilesTable.approvalStatus }).from(loopVehiclesTable)
    .innerJoin(driverProfilesTable, eq(loopVehiclesTable.driverId, driverProfilesTable.userId)).where(eq(loopVehiclesTable.id, run.vehicleId));
  if (user.role !== "driver" || assignment?.driverId !== user.id || assignment.approval !== "approved") throw new FixedLoopError(403, "This trip is assigned to another operator.");
  return assignment.driverSince;
}

/**
 * Names and pickup points are for whoever drives the trip, not for whoever
 * drives the e-jeep now: on the day of the trip and the day after. A trip that
 * nobody drove is for its driver at that time. One that is still under way
 * stays readable, so it can still be ended. Null: readable.
 */
export function namesClosed(user: { id: string; role: string }, run: Pick<FixedRun, "status" | "serviceDate" | "driverId" | "endedAt">, driverSince: Date | null): "NOT_YOUR_TRIP" | "RUN_TOO_OLD" | null {
  if (user.role !== "driver" || isRunActive(run)) return null;
  const today = manilaDate();
  // Not started: people are still coming, or it is over without having been driven.
  if (run.status === "scheduled") return run.serviceDate >= today ? null : "RUN_TOO_OLD";
  const mine = run.driverId ? run.driverId === user.id : driverSince === null || (run.endedAt !== null && run.endedAt >= driverSince);
  if (!mine) return "NOT_YOUR_TRIP";
  return run.serviceDate < addDays(today, -1) ? "RUN_TOO_OLD" : null;
}

export function requireNamesOpen(user: { id: string; role: string }, run: Pick<FixedRun, "status" | "serviceDate" | "driverId" | "endedAt">, driverSince: Date | null) {
  const closed = namesClosed(user, run, driverSince);
  if (closed === "NOT_YOUR_TRIP") throw new FixedLoopError(403, "Another driver had this trip. Only they can see its passengers.", closed);
  if (closed) throw new FixedLoopError(403, "This trip is over. You can see its passengers only on the day of the trip and the day after.", closed);
}

/** The run's service, and why it takes no new riders (null when it does). */
export async function serviceForRun(tx: Transaction, run: FixedRun): Promise<{ service: Service; problem: string | null }> {
  const [service] = await tx.select().from(services).where(eq(services.id, run.serviceId));
  if (!service!.enabled || service!.key !== FIXED_LOOP_KEY) return { service: service!, problem: "This fixed-loop service is unavailable." };
  const { problem } = await operatorOf(tx, run.vehicleId);
  return { service: service!, problem: problem && "The assigned operator is unavailable." };
}

export const ALREADY_BOOKED = "ALREADY_BOOKED";
/** The passenger's place on this trip that is still open: booked, or on board. */
export async function activeReservationId(tx: Transaction, runId: number, passengerId: string): Promise<number | null> {
  const [active] = await tx.select({ id: reservations.id }).from(reservations).where(and(eq(reservations.runId, runId), eq(reservations.passengerId, passengerId), inArray(reservations.status, ["confirmed", "boarded"])));
  return active?.id ?? null;
}

/** Saves a reservation and holds its places for every stretch of the ride. */
export async function saveReservation(
  tx: Transaction, run: FixedRun, roads: RoadLines,
  values: Omit<typeof reservations.$inferInsert, "runId" | "status" | "source"> & { source: "app" | "walk_in" },
  chosen: { seats: number[]; standing: number[] },
) {
  const state = values.source === "walk_in" ? { status: "boarded", boardedAt: new Date(), boardedStopIndex: run.currentStopIndex } : { status: "confirmed" };
  const [created] = await tx.insert(reservations).values({ ...values, runId: run.id, ...state }).returning();
  const allocations = Array.from({ length: values.dropoffIndex - values.pickupIndex }, (_, i) => values.pickupIndex + i).flatMap(segment => [
    ...chosen.seats.map(placeNumber => ({ reservationId: created!.id, runId: run.id, placeType: "seated", placeNumber, segment })),
    ...chosen.standing.map(placeNumber => ({ reservationId: created!.id, runId: run.id, placeType: "standing", placeNumber, segment })),
  ]);
  const saved = await tx.insert(places).values(allocations).returning();
  await tx.insert(auditLogsTable).values({ actorUserId: values.bookedById, action: values.source === "app" ? "fixed_loop.reserved" : "fixed_loop.walk_in", metadata: { reservationId: created!.id, runId: run.id, seated: chosen.seats.length, standing: chosen.standing.length } });
  return ticketResponse(created!, run, roads, saved);
}

export async function allocate(tx: Transaction, run: FixedRun, actorId: string, body: { requestId: string; pickupIndex: number; dropoffIndex: number; pickupKey?: string | null; dropoffKey?: string | null; seats: number[]; standing: number[] }, source: "app" | "walk_in") {
  assertJourney(run, body.pickupIndex, body.dropoffIndex);
  if (stopKeysMismatch(run.stops, [{ index: body.pickupIndex, key: body.pickupKey }, { index: body.dropoffIndex, key: body.dropoffKey }])) {
    throw stopsChanged();
  }
  const { service, problem } = await serviceForRun(tx, run);
  const [existing] = await tx.select().from(reservations).where(and(eq(reservations.bookedById, actorId), eq(reservations.requestId, body.requestId)));
  if (existing) {
    if (existing.runId !== run.id || existing.source !== source || existing.pickupIndex !== body.pickupIndex || existing.dropoffIndex !== body.dropoffIndex) throw new FixedLoopError(409, "This request was already used for a different reservation.");
    const allocations = await tx.select().from(places).where(eq(places.reservationId, existing.id));
    const booked = placeNumbers(allocations);
    const normalized = (values: number[]) => [...values].sort((a,b)=>a-b).join(",");
    if (normalized(booked.seats) !== normalized(body.seats) || normalized(booked.standing) !== normalized(body.standing)) {
      throw new FixedLoopError(409, "This request was already used for a different reservation.");
    }
    return ticketResponse(existing, run, service, allocations);
  }
  if (problem) throw new FixedLoopError(409, problem);
  if (source === "app" && !validBookingDate(run.serviceDate)) throw new FixedLoopError(409, "This departure is outside the booking window.");
  if (source === "app" && !runResponse(run, service).bookingOpen) throw new FixedLoopError(409, "Reservations for this departure have closed.");
  if (source === "walk_in" && (!isRunActive(run) || body.pickupIndex !== run.currentStopIndex)) throw new FixedLoopError(409, "Record walk-ins at the vehicle's current stop during an active trip.");
  if (source === "app" && await activeReservationId(tx, run.id, actorId)) {
    throw new FixedLoopError(409, "You already have a reservation on this departure. Cancel it before changing places.", ALREADY_BOOKED);
  }
  const available = await availablePlaces(tx, run, body.pickupIndex, body.dropoffIndex);
  if (!body.seats.every(n => available.availableSeats.includes(n)) || !body.standing.every(n => available.availableStanding.includes(n))) throw new FixedLoopError(409, "Some selected places were just booked. Refresh availability and choose again.");
  return saveReservation(tx, run, service, { passengerId: source === "app" ? actorId : null, bookedById: actorId, requestId: body.requestId, pickupIndex: body.pickupIndex, dropoffIndex: body.dropoffIndex, source }, body);
}

export async function releaseReservation(tx: Transaction, id: number, status: "cancelled" | "completed" | "no_show", noShowSource: "driver" | "run_end" | null = null, at = new Date()) {
  // Part 20: a completed ride's receipt keeps the run's driver name as it is now.
  let snapshot: { driverNameSnapshot?: string | null } = {};
  if (status === "completed") {
    const [driver] = await tx.select({ name: usersTable.fullName }).from(reservations)
      .innerJoin(runs, eq(runs.id, reservations.runId))
      .leftJoin(usersTable, eq(usersTable.id, runs.driverId))
      .where(eq(reservations.id, id));
    snapshot = { driverNameSnapshot: receiptSnapshotFields(driver?.name, null).driverNameSnapshot };
  }
  await tx.update(reservations).set({ status, noShowSource, ...snapshot }).where(eq(reservations.id, id));
  await tx.update(places).set({ releasedAt: at }).where(and(eq(places.reservationId, id), isNull(places.releasedAt)));
}

/**
 * The TRIP takes these rides away, all at one moment. `runCancelledAt` tells
 * them from a booking that the passenger gave up: the reason is the trip's.
 */
export async function loseRides(tx: Transaction, reservationIds: number[], at: Date) {
  if (reservationIds.length === 0) return;
  await tx.update(reservations).set({ status: "cancelled", runCancelledAt: at }).where(inArray(reservations.id, reservationIds));
  await tx.update(places).set({ releasedAt: at }).where(and(inArray(places.reservationId, reservationIds), isNull(places.releasedAt)));
}

/** Everyone of a trip. `driverView` leaves out the walk-ins who got off: a day of taps would make the list long, and nobody can do anything with them. */
export async function reservationsForRun(reader: Reader, run: FixedRun, roads: RoadLines, driverView: boolean) {
  const rows = await reader.select({ reservation: reservations, name: usersTable.fullName }).from(reservations)
    .leftJoin(usersTable, eq(reservations.passengerId, usersTable.id))
    .where(and(eq(reservations.runId, run.id), driverView ? or(ne(reservations.source, "walk_in"), ne(reservations.status, "completed")) : undefined))
    .orderBy(asc(reservations.pickupIndex), asc(reservations.createdAt));
  const allocations = rows.length ? await reader.select().from(places).where(inArray(places.reservationId, rows.map(r=>r.reservation.id))) : [];
  return rows.map(row => ticketResponse(row.reservation, run, roads, allocations.filter(p=>p.reservationId===row.reservation.id), row.reservation.source === "walk_in" ? "Walk-in" : row.name));
}
