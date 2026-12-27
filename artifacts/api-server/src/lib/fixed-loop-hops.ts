import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db, fixedLoopPlacesTable as places, fixedLoopReservationsTable as reservations, fixedLoopTapsTable as taps } from "@workspace/db";
import { FixedLoopError, isRunActive, lockRun, releaseReservation, samePlace, type FixedRun, type Place, type Reservation, type Transaction } from "./fixed-loop";
import { SEATED_CAPACITY, STANDING_CAPACITY } from "./fixed-loop-schedule";

/**
 * "+ 1 hopped on" and "− 1 got off" (release 2, contract 4.6): one tap, one
 * person, anywhere on a running trip. The position of the e-jeep is never
 * looked at. A tap may come twice, late or out of order over a weak signal:
 * the run's lock puts them in a row, and the tap's own id makes it count once.
 *
 * People are counted by reservation, type and number (contract 4.1). Two riders
 * can have the same number, and one who is past their own stop holds no place
 * for the road ahead, but is still on board.
 */

export const HopBody = z.object({
  tapId: z.string().min(10).max(100),
  kind: z.enum(["on", "off"]),
  /** For "off": who got off. */
  reservationId: z.number().int().positive().max(2_147_483_647).optional(),
});
type HopInput = z.infer<typeof HopBody>;

/** One person's place on the trip, also after they left. */
export type HeldPlace = Place
  & Pick<Reservation, "status" | "source" | "dropoffKind" | "pickupIndex" | "dropoffIndex" | "boardedAt">
  & { reservationId: number; /** The stretches it is held for; none once it was given back. */ segments: number[] };

/** How full the e-jeep is. The phone counts in the same way. */
export type RunLoad = { onBoard: number; seated: number; standing: number; booked: number; capacity: number; placesFree: number; full: boolean; carried: number };

const CAPACITY = SEATED_CAPACITY + STANDING_CAPACITY;
/** Seats first: that is the order in which they are given. */
const ALL_PLACES: Place[] = [["seated", SEATED_CAPACITY], ["standing", STANDING_CAPACITY]].flatMap(([type, count]) =>
  Array.from({ length: count as number }, (_, i) => ({ type: type as string, number: i + 1 })));

const isHeld = (place: HeldPlace) => place.segments.length > 0;
const isAboard = (place: HeldPlace) => place.status === "boarded" && isHeld(place);

/** The places nobody is in on the stretch `from`, each with the stretch from which a booking has it. */
function emptyPlaces(held: HeldPlace[], from: number): (Place & { until: number })[] {
  return ALL_PLACES.flatMap((place) => {
    const uses = held.filter((other) => isHeld(other) && samePlace(other, place));
    if (uses.some((other) => other.status === "boarded" || other.segments.includes(from))) return [];
    return [{ ...place, until: Math.min(...uses.flatMap((other) => other.segments).filter((segment) => segment > from)) }];
  });
}

/**
 * A booking for this stretch keeps its places free, also when somebody past
 * their own stop still sits in one of them: both people need a place. So this
 * is never more than the empty numbers, and a hop always finds one.
 */
export function loadOf(held: HeldPlace[], from: number): RunLoad {
  const aboard = held.filter(isAboard);
  const seated = aboard.filter((place) => place.type === "seated").length;
  const kept = held.filter((place) => place.status === "confirmed" && place.segments.includes(from)).length;
  const placesFree = Math.max(0, CAPACITY - aboard.length - kept);
  return {
    onBoard: aboard.length, seated, standing: aboard.length - seated,
    booked: held.filter((place) => place.status === "confirmed" && isHeld(place)).length,
    capacity: CAPACITY, placesFree, full: placesFree === 0,
    // A cancelled trip had people on board too.
    carried: held.filter((place) => ["boarded", "completed"].includes(place.status) || place.boardedAt !== null).length,
  };
}

/** Free to the last stop: a seat, else standing. Else what is free the longest. Null when the e-jeep is full. */
export function placeForHop(held: HeldPlace[], from: number, last: number): (Place & { until: number }) | null {
  if (loadOf(held, from).full) return null;
  const [best] = emptyPlaces(held, from).map((place) => ({ ...place, until: Math.min(place.until, last) })).sort((a, b) => b.until - a.until);
  return best!;
}

const isHopOn = (place: HeldPlace) => place.source === "walk_in" && place.dropoffKind === "tell_driver";

/**
 * Whose place is empty now. Nobody knows who really left, so the likeliest: a
 * booked rider whose stop is here or next, then someone who hopped on (standing
 * first: when a seat comes free, they sit down), then the nearest drop-off.
 */
export function whoGotOff(held: HeldPlace[], current: number, reservationId?: number): HeldPlace | null {
  const order = (place: HeldPlace) => {
    const byPlace = [place.type === "standing" ? 0 : 1, -place.number];
    if (isHopOn(place)) return [1, ...byPlace, place.reservationId];
    // A group gets off one after the other.
    return [place.dropoffIndex <= current + 1 ? 0 : 2, place.dropoffIndex, place.reservationId, ...byPlace];
  };
  const before = (a: number[], b: number[]) => a.map((value, i) => value - (b[i] ?? 0)).find((difference) => difference !== 0) ?? 0;
  const [first] = held
    .filter((place) => isAboard(place) && (reservationId === undefined || place.reservationId === reservationId))
    .sort((a, b) => before(order(a), order(b)));
  return first ?? null;
}

type Reader = Pick<typeof db, "select">;

function heldPlaces(reader: Reader, runId: number): Promise<HeldPlace[]> {
  return reader.select({
    reservationId: reservations.id, status: reservations.status, source: reservations.source, dropoffKind: reservations.dropoffKind,
    pickupIndex: reservations.pickupIndex, dropoffIndex: reservations.dropoffIndex, boardedAt: reservations.boardedAt,
    type: places.placeType, number: places.placeNumber,
    segments: sql<number[]>`coalesce(array_agg(${places.segment}) filter (where ${places.releasedAt} is null), '{}')`,
  }).from(places).innerJoin(reservations, eq(reservations.id, places.reservationId))
    .where(eq(places.runId, runId)).groupBy(reservations.id, places.placeType, places.placeNumber);
}

export async function runLoad(reader: Reader, run: Pick<FixedRun, "id" | "currentStopIndex">): Promise<RunLoad> {
  return loadOf(await heldPlaces(reader, run.id), run.currentStopIndex);
}

type TapPlace = { reservationId: number; type: string; number: number };

/** A rider like any other walk-in, for the reports and the installed app; `fixed_loop_taps` says who tapped and when. */
async function hopOn(tx: Transaction, run: FixedRun, held: HeldPlace[], actorId: string, tapId: string): Promise<TapPlace> {
  const from = run.currentStopIndex;
  const last = run.stops.length - 1;
  const place = placeForHop(held, from, last);
  if (!place) throw new FixedLoopError(409, "No place left. 1 person was not counted.", "FULL");
  const { type, number, until } = place;
  const [rider] = await tx.insert(reservations).values({
    // A tap id is unique for one trip only, a request id for all trips of this driver.
    runId: run.id, bookedById: actorId, requestId: `hop:${run.id}:${tapId}`, source: "walk_in",
    pickupIndex: from, dropoffIndex: last, dropoffKind: "tell_driver", status: "boarded", boardedAt: new Date(), boardedStopIndex: from,
  }).returning({ id: reservations.id });
  await tx.insert(places).values(Array.from({ length: until - from }, (_, i) => (
    { reservationId: rider!.id, runId: run.id, placeType: type, placeNumber: number, segment: from + i })));
  return { reservationId: rider!.id, type, number };
}

async function getOff(tx: Transaction, run: FixedRun, held: HeldPlace[], named?: number): Promise<TapPlace> {
  const off = whoGotOff(held, run.currentStopIndex, named);
  if (!off) throw new FixedLoopError(409, named === undefined ? "Nobody is on board." : "This passenger is not on board.", "NOBODY_ON_BOARD");
  const { reservationId, type, number } = off;
  await tx.update(places).set({ releasedAt: new Date() }).where(and(
    eq(places.reservationId, reservationId), eq(places.placeType, type), eq(places.placeNumber, number), isNull(places.releasedAt)));
  if (!held.some((place) => place !== off && place.reservationId === reservationId && isHeld(place))) {
    await releaseReservation(tx, reservationId, "completed");
    if (off.dropoffKind === "tell_driver") {
      // Now it is known. Someone who got on early may leave before the stop they had booked from.
      const dropoffIndex = Math.min(run.stops.length - 1, Math.max(off.pickupIndex, run.currentStopIndex) + 1);
      await tx.update(reservations).set({ dropoffIndex }).where(eq(reservations.id, reservationId));
    }
  }
  return { reservationId, type, number };
}

export async function recordHop(runId: number, actorId: string, { tapId, kind, reservationId }: HopInput) {
  return db.transaction(async (tx) => {
    const run = await lockRun(tx, runId);
    let [tap] = await tx.select().from(taps).where(and(eq(taps.runId, run.id), eq(taps.tapId, tapId)));
    const replayed = tap !== undefined;
    if (!tap) {
      // Only for a new tap: one that counted keeps its answer after the trip has ended.
      if (!isRunActive(run)) throw new FixedLoopError(409, "This trip is not running.", "RUN_NOT_ACTIVE");
      const held = await heldPlaces(tx, run.id);
      const place = kind === "on" ? await hopOn(tx, run, held, actorId, tapId) : await getOff(tx, run, held, reservationId);
      [tap] = await tx.insert(taps).values({
        runId: run.id, tapId, kind, actorId, stopIndex: run.currentStopIndex,
        reservationId: place.reservationId, placeType: place.type, placeNumber: place.number,
      }).returning();
    }
    const saved = tap!;
    return {
      tapId, kind: saved.kind, replayed,
      place: saved.placeType === null ? null : { type: saved.placeType, number: saved.placeNumber },
      reservationId: saved.reservationId, load: await runLoad(tx, run),
    };
  });
}
