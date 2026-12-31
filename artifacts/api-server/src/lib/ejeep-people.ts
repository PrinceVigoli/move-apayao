import { eq, inArray, sql, type SQL } from "drizzle-orm";
import { db, fixedLoopPlacesTable as places, fixedLoopReservationsTable as reservations } from "@workspace/db";

/**
 * People on the e-jeep, for the office. A booking can be for up to ten people
 * and has one phone, so bookings are never counted as people. One person is one
 * place of one booking, however many stretches of the road it is held for.
 */

type Reader = Pick<typeof db, "select">;

/** One booking, or somebody without one (`source` "walk_in"). */
export type Party = Awaited<ReturnType<typeof partiesOf>>[number];

const people = (only: SQL) => sql<number>`(count(distinct (${places.placeType}, ${places.placeNumber})) filter (where ${only}))::int`;

export async function partiesOf(reader: Reader, runIds: readonly number[]) {
  if (runIds.length === 0) return [];
  return reader.select({
    id: reservations.id, runId: reservations.runId, passengerId: reservations.passengerId, source: reservations.source, status: reservations.status,
    pickupIndex: reservations.pickupIndex, dropoffIndex: reservations.dropoffIndex, pickupKind: reservations.pickupKind, dropoffKind: reservations.dropoffKind,
    boardedAt: reservations.boardedAt, runCancelledAt: reservations.runCancelledAt, createdAt: reservations.createdAt,
    /** People whose places are held now. */
    held: people(sql`${places.releasedAt} is null`),
    /** People whose places the trip took away. */
    lost: people(sql`${places.releasedAt} = ${reservations.runCancelledAt}`),
    /** Everybody it was ever for. */
    all: people(sql`true`),
  }).from(reservations).innerJoin(places, eq(places.reservationId, reservations.id))
    .where(inArray(reservations.runId, [...runIds])).groupBy(reservations.id).orderBy(reservations.id);
}

const isBooking = (party: Party) => party.source === "app";
const total = (parties: readonly Party[], of: "held" | "lost" | "all") => parties.reduce((sum, party) => sum + party[of], 0);

/**
 * Lost by the last end of the trip. A trip can be cancelled, brought back and
 * cancelled again: who lost it the first time and did not book again has an
 * older moment.
 */
export const lostAtTheEnd = (party: Party, trip: { endedAt: Date | null }) =>
  isBooking(party) && party.runCancelledAt !== null && trip.endedAt !== null && party.runCancelledAt >= trip.endedAt;

/** The people of one trip. */
export function countPeople(parties: readonly Party[], trip: { endedAt: Date | null }) {
  const aboard = parties.filter(({ status }) => status === "boarded");
  const waiting = parties.filter((party) => isBooking(party) && party.status === "confirmed");
  return {
    /** With an open booking, on board or not. */
    booked: total([...waiting, ...aboard.filter(isBooking)], "held"),
    onBoard: total(aboard, "held"),
    waiting: total(waiting, "held"),
    /** Who is or was on board. */
    carried: total(parties.filter(({ status, boardedAt }) => status === "completed" || boardedAt !== null), "all"),
    /** Who had booked and lost the ride by the trip. */
    lost: total(parties.filter((party) => lostAtTheEnd(party, trip)), "lost"),
  };
}

/** The newest booking of each passenger on each trip: only that one says whether they are coming. */
export function newestBookings(parties: readonly Party[]): (Party & { passengerId: string })[] {
  const newest = new Map<string, Party>();
  for (const party of [...parties].sort((a, b) => a.id - b.id)) if (isBooking(party)) newest.set(`${party.runId} ${party.passengerId}`, party);
  return [...newest.values()] as (Party & { passengerId: string })[];
}
