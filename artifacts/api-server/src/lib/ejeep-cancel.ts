import { and, asc, eq, gte, inArray, or } from "drizzle-orm";
import {
  auditLogsTable, db, fixedLoopPlacesTable as places, fixedLoopReservationsTable as reservations, fixedLoopRunsTable as runs, loopVehiclesTable,
  type fixedLoopServicesTable, type FixedLoopCanceller, type FixedLoopCancelReason,
} from "@workspace/db";
import { countPeople, lostAtTheEnd, newestBookings, partiesOf, takenAtTheEnd, type Party } from "./ejeep-people";
import { driverOf, helpsUntil, NOBODY_TOLD, tellDriver, tellRiders, waitsUntil, WAITING_MS, type Rider, type Told } from "./ejeep-tell";
import {
  officeCancelled, officeEnded, officeRestored, rideAlreadyOver, rideCannotGoOn, rideDoesNotCome, rideRunsAfterAll, rideRunsAgain, type Message,
} from "./ejeep-words";
import { FixedLoopError, isRunActive, lockRun, loseRides, operatorOf, pickupOpen, type FixedRun, type Transaction } from "./fixed-loop";
import { closeRun, completeRun, endsNow, isForgotten } from "./fixed-loop-boarding";
import { publishFixedLoopChange } from "./fixed-loop-live";
import { FIXED_LOOP_KEY } from "./fixed-loop-schedule";
import { lockService } from "./fixed-loop-stops-db";
import { manilaDate } from "./manila-time";
import { Outbox } from "./push-queue";
import { haversineMeters } from "./trail-distance";
import { recordRunDistance } from "./trail-distance-db";
import { getBestDriverLocations } from "./vehicles";

/**
 * One way to take an e-jeep trip away from the people who booked it, for the
 * office, the driver's app and the switch, and the way back.
 *
 * Every write takes its locks in this order: the service row, the trips by id,
 * then the bookings in a NEW statement (a booking of the same second would be
 * missing from an older one), places, trips, vehicle, activity log. A booking,
 * a tap and the driver's buttons lock the same trip, so they come before or
 * after, never in between. There is one `now` for everything, after the locks.
 */

type Service = typeof fixedLoopServicesTable.$inferSelect;
type Actor = { id: string; role: string };
export type WhyNot = "left" | "done" | "cancelled" | "past" | "unknown";
export interface Skipped { id: number; why: WhyNot }

/** So soon after the cancel nobody has gone home yet: people get their places back. */
export const SAME_PLACES_MS = 15 * 60_000;

const idsOf = (trips: readonly FixedRun[]) => trips.map(({ id }) => id);
/** The day of all these trips, for the activity log. */
const oneDay = (trips: readonly FixedRun[]) => (trips.every(({ serviceDate }) => serviceDate === trips[0]!.serviceDate) ? trips[0]!.serviceDate : null);
const byDriver = (actor: Actor): FixedLoopCanceller => (actor.role === "driver" ? "driver" : "office");

/** It can still run: people are getting on, or it is planned and at most an hour late. */
export const canStillRun = (run: Pick<FixedRun, "status" | "departureAt">, now: Date) =>
  run.status === "boarding" || (run.status === "scheduled" && waitsUntil(run) > now);

/** Why the office can't cancel this trip. Null: it can, or did so before. */
export function whyNotCancel(run: FixedRun, today: string): WhyNot | null {
  if (run.status === "on_route") return "left";
  if (run.status === "completed") return "done";
  if (run.status === "cancelled") return run.cancelledBy === "office" || run.cancelledBy === "switch" ? null : "cancelled";
  return run.status === "scheduled" && run.serviceDate < today ? "past" : null;
}

/** What bringing a trip back would do now, for the page, the button and the switch. Null: it can't come back. */
export function comeBack(run: FixedRun, now: Date): "same_places" | "book_again" | null {
  // One that had left was not cancelled before its time: people rode it, or waited for it in vain.
  if (run.status !== "cancelled" || run.startedAt !== null) return null;
  if (run.endedAt !== null && now.getTime() - run.endedAt.getTime() < SAME_PLACES_MS) return waitsUntil(run) > now ? "same_places" : null;
  return run.departureAt > now ? "book_again" : null;
}

/** The trips of today and later that the switch cancelled. Switching on brings back those that `comeBack` lets. */
export const takenBySwitch = (serviceId: number, now: Date) =>
  and(eq(runs.serviceId, serviceId), eq(runs.status, "cancelled"), eq(runs.cancelledBy, "switch"), gte(runs.serviceDate, manilaDate(now)));

function whyNotRestore(run: FixedRun, now: Date): WhyNot | null {
  if (run.status === "on_route") return "left";
  if (run.status === "completed") return "done";
  if (run.status === "cancelled") return comeBack(run, now) ? null : run.startedAt ? "cancelled" : "past";
  return run.status === "scheduled" && run.serviceDate < manilaDate(now) ? "past" : null;
}

/** The trips of this service among `ids`, locked, always in the same order. */
async function lockTrips(tx: Transaction, serviceId: number, ids: readonly number[]): Promise<Map<number, FixedRun>> {
  const rows = await tx.select().from(runs).where(and(eq(runs.serviceId, serviceId), inArray(runs.id, [...ids]))).orderBy(asc(runs.id)).for("update");
  return new Map(rows.map((run) => [run.id, run]));
}

function choose(ids: readonly number[], found: ReadonlyMap<number, FixedRun>, whyNot: (run: FixedRun) => WhyNot | null) {
  const chosen: FixedRun[] = [];
  const skipped: Skipped[] = [];
  for (const id of new Set(ids)) {
    const run = found.get(id);
    const why = run ? whyNot(run) : "unknown";
    if (why) skipped.push({ id, why });
    else chosen.push(run!);
  }
  return { chosen, skipped };
}

/** Cancels these trips. The caller holds their locks and has checked them. */
export async function takeAway(
  tx: Transaction, trips: readonly FixedRun[], { reason, by, at }: { reason: FixedLoopCancelReason | null; by: FixedLoopCanceller; at: Date },
): Promise<FixedRun[]> {
  if (trips.length === 0) return [];
  const ids = idsOf(trips);
  const open = await tx.select({ id: reservations.id }).from(reservations)
    .where(and(inArray(reservations.runId, ids), inArray(reservations.status, ["confirmed", "boarded"])));
  await loseRides(tx, open.map(({ id }) => id), at);
  const saved = await tx.update(runs).set({ status: "cancelled", endedAt: at, cancelReasonCode: reason, cancelledBy: by }).where(inArray(runs.id, ids)).returning();
  if (trips.some(isRunActive)) {
    await tx.update(loopVehiclesTable).set({ status: "idle", updatedAt: at }).where(eq(loopVehiclesTable.id, trips[0]!.vehicleId));
  }
  return trips.map(({ id }) => saved.find((run) => run.id === id)!);
}

/** The days of these trips on which no other e-jeep comes any more. */
async function daysOver(tx: Transaction, trips: readonly FixedRun[], now: Date): Promise<Set<string>> {
  const days = new Set(trips.map(({ serviceDate }) => serviceDate));
  const left = await tx.selectDistinct({ day: runs.serviceDate }).from(runs).where(and(
    eq(runs.serviceId, trips[0]!.serviceId), inArray(runs.serviceDate, [...days]),
    or(inArray(runs.status, ["boarding", "on_route"]), and(eq(runs.status, "scheduled"), gte(runs.departureAt, new Date(now.getTime() - WAITING_MS))))));
  for (const { day } of left) days.delete(day);
  return days;
}

/**
 * Everybody whose ride these trips took away, as the trips are saved now. Unless
 * the trip arrived, also who lost it the first time and did not book again: they
 * read "runs again" in between and may wait at a stop.
 */
export async function ridersWhoLost(tx: Transaction, trips: readonly FixedRun[], now: Date): Promise<Rider[]> {
  if (trips.length === 0) return [];
  const over = await daysOver(tx, trips, now);
  const message = (run: FixedRun, onBoard: boolean): Message => {
    if (run.status !== "cancelled") return run.cancelledBy === null ? rideAlreadyOver(run, now) : rideCannotGoOn(run, run.cancelReasonCode, now);
    const none = run.cancelledBy === "switch" ? "off" : over.has(run.serviceDate) ? "day" : undefined;
    return rideDoesNotCome(run, run.cancelReasonCode, now, { onBoard, ...(none && { none }) });
  };
  return newestBookings(await partiesOf(tx, idsOf(trips))).flatMap((booking): Rider[] => {
    const run = trips.find(({ id }) => id === booking.runId)!;
    const last = lostAtTheEnd(booking, run);
    const arrived = run.status === "completed" && run.cancelledBy === null;
    if (booking.runCancelledAt === null || (!last && arrived)) return [];
    return [{
      run, booking, people: last ? booking.lost : 0, message: message(run, last && booking.boardedAt !== null), opens: "ticket", until: helpsUntil(run, booking),
    }];
  });
}

/** POST /admin/fixed-loop/cancel. */
export async function cancelRuns(actorId: string, { runIds, reason }: { runIds: number[]; reason: FixedLoopCancelReason }) {
  const outbox = new Outbox();
  const { serviceId, answer, changed } = await db.transaction(async (tx) => {
    const service = await lockService(tx, FIXED_LOOP_KEY);
    const found = await lockTrips(tx, service.id, runIds);
    const now = new Date();
    const { chosen, skipped } = choose(runIds, found, (run) => whyNotCancel(run, manilaDate(now)));
    const fresh = await takeAway(tx, chosen.filter(({ status }) => status !== "cancelled"), { reason, by: "office", at: now });
    const isNew = (run: FixedRun) => fresh.includes(run);
    // The switch would bring these back. The office wants them cancelled for a reason of their own.
    const bySwitch = idsOf(chosen.filter(({ cancelledBy }) => cancelledBy === "switch"));
    const confirmed = bySwitch.length === 0 ? []
      : await tx.update(runs).set({ cancelReasonCode: reason, cancelledBy: "office" }).where(inArray(runs.id, bySwitch)).returning();
    const trips = chosen.map((run) => [...fresh, ...confirmed].find(({ id }) => id === run.id) ?? run);

    const riders = await ridersWhoLost(tx, trips, now);
    const told = await tellRiders(tx, outbox, riders, now, ({ run }) => isNew(run));
    // Nothing to tell the driver about a trip that is long over. With people getting on they stand at the stop, however late it is.
    const isCurrent = (run: FixedRun) => helpsUntil(run) > now || riders.some((rider) => rider.run.id === run.id && rider.until > now)
      || (run.serviceDate === manilaDate(now) && chosen.some(({ id, status }) => id === run.id && status === "boarding"));
    const current = trips.filter(isCurrent);
    const news = current.filter(isNew);
    const driver = current.length === 0 ? null
      : await tellDriver(tx, outbox, await driverOf(tx, service.vehicleId), news.length > 0 ? officeCancelled(news, now) : null);
    const logged = trips.filter((run) => isNew(run) || confirmed.includes(run));
    if (logged.length > 0) {
      const people = riders.filter(({ run }) => logged.includes(run)).reduce((sum, rider) => sum + rider.people, 0);
      await tx.insert(auditLogsTable).values({ actorUserId: actorId, action: "fixed_loop.runs_cancelled", metadata: { runIds: idsOf(logged), date: oneDay(logged), reason, people } });
    }
    return { serviceId: service.id, changed: fresh.length > 0, answer: { cancelled: idsOf(trips), skipped, told: { ...told, driver } satisfies Told } };
  });
  outbox.send();
  if (changed) void publishFixedLoopChange(serviceId, 0);
  return answer;
}

export async function assertCanRun(tx: Transaction, service: Service): Promise<void> {
  if (!service.enabled) throw new FixedLoopError(409, "The e-jeep is switched off. Switch it on first.", "EJEEP_OFF");
  await assertMayDrive(tx, service);
}
export async function assertMayDrive(tx: Transaction, service: Service): Promise<void> {
  if ((await operatorOf(tx, service.vehicleId)).problem) {
    throw new FixedLoopError(409, "Nobody may drive the e-jeep now. Choose a driver first.", "NOBODY_MAY_DRIVE");
  }
}

/** Plans these cancelled trips again. The caller holds their locks and has checked them. */
export async function bringBack(tx: Transaction, service: Service, trips: readonly FixedRun[], now: Date): Promise<{
  saved: FixedRun[]; riders: Rider[]; keptPlaces: number; /** So soon after the cancel that who had been marked as on board may still be there. */ wereAboard: boolean;
}> {
  if (trips.length === 0) return { saved: [], riders: [], keptPlaces: 0, wereAboard: false };
  const parties = await partiesOf(tx, idsOf(trips));
  const tripOf = ({ runId }: Party) => trips.find(({ id }) => id === runId)!;

  const soon = parties.filter((party) => comeBack(tripOf(party), now) === "same_places");
  const kept = soon.filter((party) => lostAtTheEnd(party, tripOf(party)));
  // Also who had no booking.
  const wereAboard = soon.some((party) => party.boardedAt !== null && takenAtTheEnd(party, tripOf(party)));
  // Usually one moment: that of the press.
  for (const at of new Set(kept.map(({ runCancelledAt }) => runCancelledAt!.getTime()))) {
    const ids = kept.filter(({ runCancelledAt }) => runCancelledAt!.getTime() === at).map(({ id }) => id);
    await tx.update(places).set({ releasedAt: null }).where(and(inArray(places.reservationId, ids), eq(places.releasedAt, new Date(at))));
    // Nobody sits in it now, also not who had got on already.
    await tx.update(reservations).set({ status: "confirmed", runCancelledAt: null, boardedAt: null, boardedStopIndex: null }).where(inArray(reservations.id, ids));
  }

  // Nobody has a ticket for the old stops of these.
  const empty = trips.filter(({ id }) => !parties.some(({ runId }) => runId === id));
  for (const [direction, stops] of [["to_asc", service.outboundStops], ["to_pudtol", service.returnStops]] as const) {
    const ids = idsOf(empty.filter((run) => run.direction === direction));
    if (ids.length > 0) await tx.update(runs).set({ stops }).where(inArray(runs.id, ids));
  }
  const rows = await tx.update(runs).set({ status: "scheduled", endedAt: null, cancelReasonCode: null, cancelledBy: null, restoredAt: now }).where(inArray(runs.id, idsOf(trips))).returning();
  const saved = trips.map(({ id }) => rows.find((run) => run.id === id)!);

  const riders = newestBookings(parties).filter(({ runCancelledAt }) => runCancelledAt !== null).map((booking): Rider => {
    const run = saved.find(({ id }) => id === booking.runId)!;
    // Who lost it at an earlier cancel can be told about a trip that is long late.
    const same = kept.some(({ id }) => id === booking.id);
    return {
      run, booking, people: lostAtTheEnd(booking, tripOf(booking)) ? booking.lost : 0,
      message: same ? rideRunsAfterAll(run, now) : rideRunsAgain(run, now, pickupOpen(run, now.getTime())),
      opens: same ? "ticket" : "home", until: helpsUntil(run, booking),
    };
  });
  return { saved, riders, keptPlaces: kept.reduce((sum, { lost }) => sum + lost, 0), wereAboard };
}

/** POST /admin/fixed-loop/restore. */
export async function restoreRuns(actorId: string, runIds: number[]) {
  const outbox = new Outbox();
  const { serviceId, answer, changed } = await db.transaction(async (tx) => {
    const service = await lockService(tx, FIXED_LOOP_KEY);
    await assertCanRun(tx, service);
    const found = await lockTrips(tx, service.id, runIds);
    const now = new Date();
    const { chosen, skipped } = choose(runIds, found, (run) => whyNotRestore(run, now));
    const { saved, riders, keptPlaces, wereAboard } = await bringBack(tx, service, chosen.filter(({ status }) => status === "cancelled"), now);
    let told = NOBODY_TOLD;
    if (saved.length > 0) {
      const people = await tellRiders(tx, outbox, riders, now);
      told = { ...people, driver: await tellDriver(tx, outbox, await driverOf(tx, service.vehicleId), officeRestored(saved, now, wereAboard)) };
      await tx.insert(auditLogsTable).values({ actorUserId: actorId, action: "fixed_loop.runs_restored", metadata: { runIds: idsOf(saved), date: oneDay(saved), people: people.people, keptPlaces } });
    }
    return { serviceId: service.id, changed: saved.length > 0, answer: { restored: idsOf(chosen), skipped, keptPlaces, told } };
  });
  outbox.send();
  if (changed) void publishFixedLoopChange(serviceId, 0);
  return answer;
}

/** Ends a trip that is on the road; `early`: it could not go on. */
async function endOnTheRoad(tx: Transaction, outbox: Outbox, run: FixedRun, actor: Actor, early: { reason: FixedLoopCancelReason | null } | null, now: Date) {
  // A driver who arrives ends it with `completeInApp`, so here it is the office, and later.
  const saved = await closeRun(tx, run, now, early ? { early: { reason: early.reason, by: byDriver(actor) } } : { arrivedBefore: true });
  const told = await tellRiders(tx, outbox, await ridersWhoLost(tx, [saved], now), now);
  await tx.insert(auditLogsTable).values({
    actorUserId: actor.id, action: "fixed_loop.run_ended",
    metadata: { runId: run.id, how: early ? "cannot_go_on" : "arrived", reason: early?.reason ?? null, people: told.people },
  });
  return { saved, told };
}

/** POST /admin/fixed-loop/runs/:id/end. */
export async function endRun(actor: Actor, runId: number, { how, reason }: { how: "arrived" | "cannot_go_on"; reason: FixedLoopCancelReason | null }) {
  const outbox = new Outbox();
  const { serviceId, answer, changed } = await db.transaction(async (tx) => {
    const service = await lockService(tx, FIXED_LOOP_KEY);
    const run = await lockRun(tx, runId);
    const now = new Date();
    const endedEarly = how === "cannot_go_on";
    if (run.status === "scheduled" || run.status === "boarding") throw new FixedLoopError(409, "This trip has not left. Cancel it instead.", "NOT_LEFT");
    const isNew = run.status === "on_route";
    // The same answer again when the first one got lost.
    if (!isNew && (run.status !== "completed" || (run.cancelledBy !== null) !== endedEarly)) throw new FixedLoopError(409, "This trip is over already.", "TRIP_OVER");
    const { saved, told } = isNew
      ? await endOnTheRoad(tx, outbox, run, actor, endedEarly ? { reason } : null, now)
      : { saved: run, told: await tellRiders(tx, outbox, await ridersWhoLost(tx, [run], now), now, () => false) };
    const driver = await tellDriver(tx, outbox, await driverOf(tx, service.vehicleId), isNew ? officeEnded(run, now) : null);
    const { carried } = countPeople(await partiesOf(tx, [run.id]), saved);
    return { serviceId: service.id, changed: isNew, answer: { endedEarly, carried, told: { ...told, driver } satisfies Told } };
  });
  outbox.send();
  if (changed) {
    void publishFixedLoopChange(serviceId, 0);
    void recordRunDistance(runId);
  }
  return answer;
}

/**
 * "Cancel trip" in the driver's app, which asks for no reason. A trip that
 * somebody rode, or that passed a stop, was not cancelled: it ended on the way.
 */
export async function cancelInApp(tx: Transaction, outbox: Outbox, run: FixedRun, actor: Actor, confirmAlighted: boolean): Promise<FixedRun> {
  if (run.status === "cancelled" || (run.status === "completed" && run.cancelledBy === "driver")) return run;
  if (run.status === "completed") throw new FixedLoopError(409, "A completed trip cannot be cancelled.");
  const now = new Date();
  const parties = await partiesOf(tx, [run.id]);
  if (!confirmAlighted && parties.some(({ status }) => status === "boarded")) {
    throw new FixedLoopError(409, "Confirm that all onboard passengers have alighted before cancelling this trip.");
  }
  if (run.status === "on_route" && (run.currentStopIndex > 0 || countPeople(parties, run).carried > 0)) {
    return (await endOnTheRoad(tx, outbox, run, actor, { reason: null }, now)).saved;
  }
  const [saved] = await takeAway(tx, [run], { reason: null, by: byDriver(actor), at: now });
  await tx.insert(auditLogsTable).values({ actorUserId: actor.id, action: "fixed_loop.run_cancelled", metadata: { runId: run.id } });
  await tellRiders(tx, outbox, await ridersWhoLost(tx, [saved!], now), now);
  return saved!;
}

/** Farther than this from the last stop, with somebody still waiting for it, the e-jeep did not arrive. */
const NOT_ARRIVED_M = 1_000;

async function stoppedOnTheWay(tx: Transaction, run: FixedRun, now: Date): Promise<boolean> {
  const end = run.stops.at(-1)!;
  // Hours later the driver is at home, and the place says nothing about the trip.
  if (end.lat == null || end.lon == null || isForgotten(run, now)) return false;
  // Who booked from a stop that it has passed did not come.
  const [waiting] = await tx.select({ id: reservations.id }).from(reservations)
    .where(and(eq(reservations.runId, run.id), eq(reservations.status, "confirmed"), gte(reservations.pickupIndex, run.currentStopIndex))).limit(1);
  if (!waiting) return false;
  const driverId = await driverOf(tx, run.vehicleId);
  const at = (await getBestDriverLocations([driverId], tx)).get(driverId);
  const isFresh = at !== undefined && at.isOnShift && now.getTime() - at.capturedAt.getTime() <= 3 * 60_000;
  return isFresh && haversineMeters(at, { lat: end.lat, lon: end.lon }) > NOT_ARRIVED_M;
}

/** "End this trip" in the driver's app. */
export async function finishInApp(tx: Transaction, outbox: Outbox, run: FixedRun, actor: Actor, confirmAlighted: boolean): Promise<FixedRun> {
  if (!(await endsNow(tx, run, confirmAlighted))) return run;
  const now = new Date();
  if (await stoppedOnTheWay(tx, run, now)) return (await endOnTheRoad(tx, outbox, run, actor, { reason: null }, now)).saved;
  return completeInApp(tx, outbox, run, actor);
}

/** The last stop, or the end of a trip that arrived. Who booked it after a forgotten end is told. */
export async function completeInApp(tx: Transaction, outbox: Outbox, run: FixedRun, actor: Actor): Promise<FixedRun> {
  const saved = await completeRun(tx, run, actor.id);
  const now = new Date();
  await tellRiders(tx, outbox, await ridersWhoLost(tx, [saved], now), now);
  return saved;
}
