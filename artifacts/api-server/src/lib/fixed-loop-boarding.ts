import { and, eq, gte, inArray, isNull, lt, lte } from "drizzle-orm";
import {
  auditLogsTable, fixedLoopPlacesTable as places, fixedLoopReservationsTable as reservations, fixedLoopRunsTable as runs, loopVehiclesTable,
} from "@workspace/db";
import {
  activeReservationId, ALREADY_BOOKED, availablePlaces, FixedLoopError, isRunActive, placesAboard, releaseReservation, samePlace,
  type FixedRun, type Place, type Reservation, type Transaction,
} from "./fixed-loop";

/**
 * Booked riders getting on, and the driver moving and ending the trip (release
 * 2, contract 4.5). The e-jeep stops anywhere, so a rider may get on at any
 * stop. A tap sent again over a weak signal answers 200 and changes nothing.
 * The caller holds the run's lock.
 */

export type CheckInAction = "board" | "no_show";

/** The rider is already what this tap says. A finished trip has turned "on board" into completed. */
function alreadyDone(reservation: Reservation, action: CheckInAction): boolean {
  if (action === "no_show") return reservation.status === "no_show";
  return reservation.status === "boarded" || (reservation.status === "completed" && reservation.boardedAt !== null);
}

export async function checkIn(tx: Transaction, run: FixedRun, reservation: Reservation, action: CheckInAction, actorId: string) {
  if (alreadyDone(reservation, action)) return { reservation, changed: false };
  const awaited = reservation.status === "confirmed" || (action === "board" && reservation.status === "no_show");
  if (!awaited || !isRunActive(run)) throw new FixedLoopError(409, "This reservation is not awaiting boarding on an active trip.");
  if (action === "board") await getOn(tx, run, reservation);
  else {
    // Before that the passenger may still come.
    if (run.status !== "on_route") throw new FixedLoopError(409, "A no-show can only be confirmed after departure.");
    await releaseReservation(tx, reservation.id, "no_show", "driver");
  }
  await tx.insert(auditLogsTable).values({ actorUserId: actorId, action: action === "board" ? "fixed_loop.boarded" : "fixed_loop.no_show", metadata: { reservationId: reservation.id, runId: run.id } });
  const [saved] = await tx.select().from(reservations).where(eq(reservations.id, reservation.id));
  return { reservation: saved!, changed: true };
}

async function getOn(tx: Transaction, run: FixedRun, reservation: Reservation) {
  const from = run.currentStopIndex;
  // Someone who gets on after their own drop-off stop still takes a place.
  const to = Math.max(reservation.dropoffIndex, from + 1);
  const mine: Place[] = [];
  for (const row of await tx.select().from(places).where(eq(places.reservationId, reservation.id)).orderBy(places.id)) {
    const place = { type: row.placeType, number: row.placeNumber };
    if (!mine.some((other) => samePlace(other, place))) mine.push(place);
  }
  const held = reservation.status === "confirmed" ? mine : await placesAgain(tx, run, reservation, mine, from, to);

  // The stretches still missing, with the same number. Where it is taken, the rider is on board all the same.
  const used = new Set((await tx.select().from(places)
    .where(and(eq(places.runId, run.id), isNull(places.releasedAt), gte(places.segment, from), lt(places.segment, to))))
    .map((row) => `${row.placeType} ${row.placeNumber} ${row.segment}`));
  const missing = held.flatMap(({ type, number }) => Array.from({ length: to - from }, (_, i) => from + i)
    .filter((segment) => !used.has(`${type} ${number} ${segment}`))
    .map((segment) => ({ reservationId: reservation.id, runId: run.id, placeType: type, placeNumber: number, segment })));
  if (missing.length) await tx.insert(places).values(missing);
  await tx.update(reservations)
    .set({ status: "boarded", boardedAt: new Date(), boardedStopIndex: from, noShowSource: null })
    .where(eq(reservations.id, reservation.id));
}

/** After "Not here" the places were given back: the same ones where nobody took them, else the first free ones. */
async function placesAgain(tx: Transaction, run: FixedRun, reservation: Reservation, mine: Place[], from: number, to: number): Promise<Place[]> {
  if (reservation.passengerId && await activeReservationId(tx, run.id, reservation.passengerId)) {
    throw new FixedLoopError(409, "This passenger already has another place on this trip.", ALREADY_BOOKED);
  }
  const aboard = await placesAboard(tx, run.id);
  const { availableSeats, availableStanding } = await availablePlaces(tx, run, from, to);
  const free = [
    ...availableSeats.map((number) => ({ type: "seated", number })), ...availableStanding.map((number) => ({ type: "standing", number })),
  ].filter((place) => !aboard.some((other) => samePlace(other, place)));
  const kept = mine.filter((place) => free.some((other) => samePlace(other, place)));
  const others = free.filter((place) => !mine.some((other) => samePlace(other, place))).slice(0, mine.length - kept.length);
  if (kept.length + others.length < mine.length) {
    throw new FixedLoopError(409, mine.length === 1 ? "No place left. 1 person was not counted." : `No place left. ${mine.length} people were not counted.`, "FULL");
  }
  // Nothing of the released rows is left: the ticket must show only the places used now.
  await tx.delete(places).where(eq(places.reservationId, reservation.id));
  return [...kept, ...others];
}

/**
 * "Arrived at …": the next stop. With `keepBoarded` the driver counts each rider off, so nobody is taken off here before
 * the last stop. The installed app does not send it: there the riders due at the stop get off on arrival.
 */
export async function arriveAtNextStop(tx: Transaction, run: FixedRun, actorId: string, keepBoarded: boolean): Promise<FixedRun> {
  const next = run.currentStopIndex + 1;
  if (next >= run.stops.length) throw new FixedLoopError(409, "The last stop has already been reached.");
  if (!keepBoarded) {
    // It shows "Confirm boarded" only at the passenger's own stop: past it, a rider on board could only end as "no show".
    const [unmarked] = await tx.select({ id: reservations.id }).from(reservations)
      .where(and(eq(reservations.runId, run.id), eq(reservations.status, "confirmed"), lte(reservations.pickupIndex, run.currentStopIndex))).limit(1);
    if (unmarked) throw new FixedLoopError(409, "Confirm boarding or no-show for passengers at this stop before advancing.");
  }
  if (next === run.stops.length - 1) return completeRun(tx, run, actorId);
  if (!keepBoarded) {
    const boarded = await tx.select().from(reservations).where(and(eq(reservations.runId, run.id), eq(reservations.status, "boarded")));
    for (const reservation of boarded.filter((r) => r.dropoffIndex <= next)) await releaseReservation(tx, reservation.id, "completed");
  }
  const [saved] = await tx.update(runs).set({ currentStopIndex: next }).where(eq(runs.id, run.id)).returning();
  await tx.insert(auditLogsTable).values({ actorUserId: actorId, action: "fixed_loop.stop_confirmed", metadata: { runId: run.id, stopIndex: next } });
  return saved!;
}

/** "End this trip", from any stop. */
export async function finishRun(tx: Transaction, run: FixedRun, actorId: string, confirmAlighted: boolean): Promise<FixedRun> {
  if (run.status === "completed") return run;
  if (run.status === "cancelled") throw new FixedLoopError(409, "This trip is unavailable.");
  if (run.status !== "on_route") throw new FixedLoopError(409, "This trip has not left yet.");
  if (!confirmAlighted) {
    const [aboard] = await tx.select({ id: reservations.id }).from(reservations).where(and(eq(reservations.runId, run.id), eq(reservations.status, "boarded"))).limit(1);
    if (aboard) throw new FixedLoopError(409, "Confirm that everyone on board has got off before you end this trip.");
  }
  return completeRun(tx, run, actorId);
}

/** The trip is over: who is on board has arrived, who was never answered did not ride. */
async function completeRun(tx: Transaction, run: FixedRun, actorId: string): Promise<FixedRun> {
  const open = await tx.select().from(reservations).where(and(eq(reservations.runId, run.id), inArray(reservations.status, ["confirmed", "boarded"])));
  for (const { id, status } of open) {
    if (status === "boarded") await releaseReservation(tx, id, "completed");
    else await releaseReservation(tx, id, "no_show", "run_end");
  }
  const last = run.stops.length - 1;
  const [saved] = await tx.update(runs).set({ currentStopIndex: last, status: "completed", endedAt: new Date() }).where(eq(runs.id, run.id)).returning();
  await tx.update(loopVehiclesTable).set({ status: "idle", updatedAt: new Date() }).where(eq(loopVehiclesTable.id, run.vehicleId));
  await tx.insert(auditLogsTable).values({ actorUserId: actorId, action: "fixed_loop.completed", metadata: { runId: run.id, stopIndex: last, fromStopIndex: run.currentStopIndex } });
  return saved!;
}
