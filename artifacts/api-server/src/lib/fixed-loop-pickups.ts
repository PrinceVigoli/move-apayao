import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, fixedLoopPlacesTable as places, fixedLoopReservationsTable as reservations, loopVehiclesTable } from "@workspace/db";
import {
  activeReservationId, ALREADY_BOOKED, availablePlaces, FixedLoopError, getRun, lockRun, pickupOpen, placeNumbers, placesAboard, samePlace, saveReservation, serviceForRun, stopsChanged,
  ticketResponse,
  type FixedRun, type Reservation,
} from "./fixed-loop";
import { stopKeysMismatch } from "./fixed-loop-stops";
import { decodeLine, HOP_RADIUS_M, lineForRun, nearestOn, passesOf, segmentAt, type LinePoint, type RoadPath, type StopLine } from "./road-line";
import { haversineMeters } from "./trail-distance";
import { getBestDriverLocations } from "./vehicles";

/**
 * Booking the e-jeep by a point on its road (release 2, contract 4.4): "Pick me
 * up here", also while the trip is running. A place is still held by stretches
 * between stops, so a point holds the whole stretch it is on.
 *
 * Some stops have no map pin. Their place on the road is only an even guess, so
 * a guess never refuses a booking: what is behind the e-jeep, and what comes
 * before what, is told by pins, by points and by the e-jeep's own position.
 */

/** A drop-off this close after the pickup is no ride. */
const MIN_RIDE_M = 50;
/** An older position of the e-jeep says nothing about what it has passed. */
const FIX_FRESH_MS = 60_000;
/** Stops along the line are rounded to 0.1 m. */
const ROUNDING_M = 0.1;

const Spot = z.object({ kind: z.literal("spot"), lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) });
const StopChoice = z.object({ kind: z.literal("stop"), index: z.number().int().min(0), key: z.string().min(1).max(64).nullish() });
const TellDriver = z.object({ kind: z.literal("tell_driver") });

export const CreatePickupBody = z.object({
  runId: z.number().int().positive().max(2_147_483_647),
  requestId: z.string().min(10).max(100),
  people: z.number().int().min(1).max(10).default(1),
  pickup: z.discriminatedUnion("kind", [Spot, StopChoice]),
  dropoff: z.discriminatedUnion("kind", [Spot, StopChoice, TellDriver]),
});
export type CreatePickupInput = z.infer<typeof CreatePickupBody>;

export type JourneyRun = Pick<FixedRun, "stops" | "status" | "currentStopIndex">;
/** Where someone gets on and off, as the reservation keeps it. */
export type Journey = Pick<Reservation,
  "pickupIndex" | "dropoffIndex" | "pickupKind" | "dropoffKind" | "pickupLat" | "pickupLon" | "dropoffLat" | "dropoffLon" | "pickupMeasureM">;

const refusal = (code: string, message: string, extra?: Record<string, unknown>) => new FixedLoopError(409, message, code, extra);
const wrongWay = () => refusal("WRONG_WAY", "This trip goes the other way.");
const alreadyPassed = () => refusal("ALREADY_PASSED", "The e-jeep has already passed there. Choose a spot ahead, or the next trip.");

/** The road at a point: every time the trip passes it, in travel order. */
function spotsAt(path: RoadPath, point: LinePoint) {
  const passes = passesOf(path, point);
  if (passes.length > 0) return passes;
  const { lat, lon, distanceM } = nearestOn(path, point);
  throw refusal("TOO_FAR_FROM_ROUTE", "We moved the dot onto the route. Check it.", { nearest: { lat, lon, distanceM: Math.round(distanceM * 10) / 10 } });
}

/** The last stop with a pin, from stop `index` back; metres along the line, 0 when there is none. */
const lastPinnedM = (line: StopLine, index: number) => line.stopMeasuresM[line.stopPinned.lastIndexOf(true, index)] ?? 0;

/** The farthest that stop `index` can be: without a pin it is somewhere before the next stop that has one. */
function farthestM(path: RoadPath, line: StopLine, index: number): number {
  const pinned = line.stopPinned.indexOf(true, index);
  return pinned < 0 ? path.lengthM : line.stopMeasuresM[pinned]!;
}

/** Metres along the line for the e-jeep; null when it is not on its road. Where the road passes twice, the first pass that its reached stops allow. */
function vehicleOnLine(path: RoadPath, line: StopLine, reached: number, at: LinePoint): number | null {
  const passes = passesOf(path, at);
  const fromM = lastPinnedM(line, reached) - HOP_RADIUS_M;
  return (passes.find((pass) => pass.measureM >= fromM) ?? passes.at(-1))?.measureM ?? null;
}

/**
 * The journey for a pickup and a drop-off on this trip, or the refusal.
 * `vehicleAt` is the e-jeep's own position when that is fresh.
 */
export function planJourney(
  run: JourneyRun,
  line: StopLine | null,
  pickup: CreatePickupInput["pickup"],
  dropoff: CreatePickupInput["dropoff"],
  vehicleAt: LinePoint | null,
): Journey {
  const last = run.stops.length - 1;
  const choices = [pickup, dropoff].flatMap((place) => (place.kind === "stop" ? [place] : []));
  if (stopKeysMismatch(run.stops, choices)) throw stopsChanged();
  if (choices.some(({ index }) => index > last)) throw new FixedLoopError(400, "Choose pickup and drop-off stops in this run's travel order.");

  const path = line && decodeLine(line.polyline);
  if (!path && (pickup.kind === "spot" || dropoff.kind === "spot")) {
    throw refusal("NO_ROAD_LINE", "Pick-up along the road is not ready yet. Choose a stop.");
  }
  const getOn = path && pickup.kind === "spot" ? spotsAt(path, pickup) : [];
  const getOff = path && dropoff.kind === "spot" ? spotsAt(path, dropoff) : [];

  // What the e-jeep has passed already.
  const running = run.status === "on_route";
  const reached = run.currentStopIndex;
  const vehicleM = running && path && vehicleAt ? vehicleOnLine(path, line, reached, vehicleAt) : null;
  const passedM = !running || !line ? 0 : vehicleM === null ? lastPinnedM(line, reached) : vehicleM - HOP_RADIUS_M;

  // The pickup: its stretch, and the metres it is certainly not before.
  const spot = getOn.find(({ measureM }) => measureM >= passedM - ROUNDING_M);
  let pickupIndex: number;
  let fromM: number;
  if (pickup.kind === "spot") {
    if (!spot) throw alreadyPassed();
    pickupIndex = Math.max(segmentAt(line!.stopMeasuresM, spot.measureM), reached);
    fromM = spot.measureM;
  } else {
    pickupIndex = pickup.index;
    // Nobody gets off behind the e-jeep either.
    fromM = line ? Math.max(lastPinnedM(line, pickup.index), passedM) : 0;
    if (running && pickup.index <= reached) throw alreadyPassed();
    if (vehicleM !== null && farthestM(path!, line!, pickup.index) < passedM) throw alreadyPassed();
    if (pickup.index === last) throw wrongWay();
  }

  // The drop-off, after the pickup.
  let dropoffIndex: number;
  const end = getOff.find(({ measureM }) => measureM >= fromM + MIN_RIDE_M);
  if (dropoff.kind === "spot") {
    if (!end) throw wrongWay();
    dropoffIndex = Math.max(segmentAt(line!.stopMeasuresM, end.measureM) + 1, pickupIndex + 1);
  } else {
    dropoffIndex = dropoff.kind === "stop" ? dropoff.index : last;
    if (spot) {
      if (dropoffIndex <= reached || fromM + MIN_RIDE_M > farthestM(path!, line!, dropoffIndex)) throw wrongWay();
      pickupIndex = Math.min(pickupIndex, dropoffIndex - 1);
    } else if (dropoffIndex <= pickupIndex) throw wrongWay();
  }

  return {
    pickupIndex, dropoffIndex, pickupKind: pickup.kind, dropoffKind: dropoff.kind,
    pickupLat: spot?.lat ?? null, pickupLon: spot?.lon ?? null, pickupMeasureM: spot?.measureM ?? null,
    dropoffLat: end?.lat ?? null, dropoffLon: end?.lon ?? null,
  };
}

/** Where the e-jeep of a running trip is, when its position is under a minute old. */
async function freshPosition(run: FixedRun): Promise<LinePoint | null> {
  if (run.status !== "on_route") return null;
  const [vehicle] = await db.select({ driverId: loopVehiclesTable.driverId }).from(loopVehiclesTable).where(eq(loopVehiclesTable.id, run.vehicleId));
  const position = vehicle && (await getBestDriverLocations([vehicle.driverId])).get(vehicle.driverId);
  return position && Date.now() - position.capturedAt.getTime() < FIX_FRESH_MS ? { lat: position.lat, lon: position.lon } : null;
}

/** Whether a request is the one that made this reservation. A point is compared with its place on the road, at most 100 m away. */
function sameRequest(stored: Reservation, heldPlaces: number, body: CreatePickupInput): boolean {
  const same = (side: "pickup" | "dropoff") => {
    const asked = body[side];
    if (asked.kind !== stored[`${side}Kind`]) return false;
    if (asked.kind === "stop") return asked.index === stored[`${side}Index`];
    if (asked.kind === "tell_driver") return true;
    return haversineMeters(asked, { lat: stored[`${side}Lat`]!, lon: stored[`${side}Lon`]! }) <= HOP_RADIUS_M + 1;
  };
  return stored.runId === body.runId && stored.source === "app" && heldPlaces === body.people && same("pickup") && same("dropoff");
}

/** Books places for a passenger; the server picks which. The same requestId gives the first booking again. */
export async function bookPickup(passengerId: string, body: CreatePickupInput) {
  // Before the transaction: a second connection must not be needed while the run is locked.
  const vehicleAt = await freshPosition(await getRun(body.runId));
  return db.transaction(async (tx) => {
    const run = await lockRun(tx, body.runId);
    const { service, problem } = await serviceForRun(tx, run);
    const [existing] = await tx.select().from(reservations).where(and(eq(reservations.bookedById, passengerId), eq(reservations.requestId, body.requestId)));
    if (existing) {
      const held = await tx.select().from(places).where(eq(places.reservationId, existing.id));
      const { seats, standing } = placeNumbers(held);
      if (!sameRequest(existing, seats.length + standing.length, body)) {
        throw new FixedLoopError(409, "This request was already used for a different reservation.");
      }
      return { reservation: ticketResponse(existing, run, service, held), serviceId: run.serviceId, replayed: true };
    }
    if (problem || !pickupOpen(run)) throw refusal("PICKUP_CLOSED", "This trip is closed. Choose another.");
    if (await activeReservationId(tx, run.id, passengerId)) throw refusal(ALREADY_BOOKED, "You already have a place on this trip.");
    const journey = planJourney(run, lineForRun(service, run), body.pickup, body.dropoff, vehicleAt);
    const free = await availablePlaces(tx, run, journey.pickupIndex, journey.dropoffIndex);
    // Somebody may still sit in a place that is free by then: that one is given last.
    const aboard = await placesAboard(tx, run.id);
    const emptyFirst = (type: string, numbers: number[]) => {
      const inUse = (number: number) => aboard.some((place) => samePlace(place, { type, number }));
      return [...numbers.filter((number) => !inUse(number)), ...numbers.filter(inUse)];
    };
    const seats = emptyFirst("seated", free.availableSeats).slice(0, body.people);
    const standing = emptyFirst("standing", free.availableStanding).slice(0, body.people - seats.length);
    if (seats.length + standing.length < body.people) throw refusal("FULL", "The e-jeep is full.");
    const values = { ...journey, passengerId, bookedById: passengerId, requestId: body.requestId, source: "app" as const };
    return { reservation: await saveReservation(tx, run, service, values, { seats, standing }), serviceId: run.serviceId, replayed: false };
  });
}
