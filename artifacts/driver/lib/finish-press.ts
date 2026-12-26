/**
 * "Cash received, finish trip", as this driver pressed it since the app was
 * started. The server's answer can get lost on a weak signal; then a later
 * read of the ride shows that it is finished, and this tells it apart from a
 * ride that the office or another phone finished.
 */
import type { TripStatus } from "@workspace/api-client-react";
import { openRide } from "./open-rides";

/** Trip → the cash on the sheet when the driver confirmed it. */
const presses = new Map<number, number | null>();

export function noteFinishPress(tripId: number, cash: number | null): void {
  presses.set(tripId, cash);
}

export const finishPressed = (tripId: number): boolean => presses.has(tripId);

export function forgetFinishPress(tripId: number): void {
  presses.delete(tripId);
}

/** The rides whose press has no answer yet, the newest first. */
export const unansweredPresses = (): number[] => [...presses.keys()].reverse();

type RideLike = { id: number; status: string };

/** A page of a ride is in front: it tells what became of its ride itself, and nothing may disturb a request. */
const ridePageInFront = (pathname: string): boolean => pathname.startsWith("/trip/");

/**
 * The driver left the ride's page before the answer came. The rides to read
 * again now: the list (undefined before its first answer) does not have them
 * in progress any more.
 */
export function pressesToRead(input: {
  presses: readonly number[];
  trips: readonly RideLike[] | undefined;
  /** The page in front. */
  pathname: string;
}): number[] {
  const { presses: open, trips, pathname } = input;
  if (!trips || ridePageInFront(pathname)) return [];
  return open.filter((id) => !trips.some((trip) => trip.id === id && trip.status === "in_progress"));
}

/**
 * What to do with the press when its ride was read. "tell": Home says it.
 * "count": only today's sum is read again, because the driver is with another
 * ride by now, or Home tells of another one. "forget": it was cancelled.
 */
export function pressEnd(input: {
  tripId: number;
  status: TripStatus;
  trips: readonly RideLike[] | undefined;
  pathname: string;
  /** The finished ride that Home tells of now. */
  onHome: number | null;
}): "tell" | "count" | "forget" | "keep" {
  const { tripId, status, trips, pathname, onHome } = input;
  if (ridePageInFront(pathname)) return "keep";
  if (status === "cancelled") return "forget";
  if (status !== "completed") return "keep";
  const another = openRide(trips?.filter((trip) => trip.id !== tripId));
  return another || (onHome !== null && onHome !== tripId) ? "count" : "tell";
}

/** For the ride that reads as finished: what this driver took for it, once. Null when there is nothing to tell. */
export function takeFinishPress(tripId: number): { cash: number | null } | null {
  const cash = presses.get(tripId);
  if (cash === undefined) return null;
  presses.delete(tripId);
  return { cash };
}

/** Home's list of rides, read some seconds ago, with this one finished. */
export function finishedInList<T extends { id: number; status: string }>(trips: readonly T[], tripId: number): T[] {
  return trips.map((trip) => (trip.id === tripId ? { ...trip, status: "completed" } : trip));
}

/**
 * The server said no, so this press cannot finish the ride any more. After a
 * lost answer it still can. `status`: the ride as read again, undefined when
 * it could not be read.
 */
export function finishRefused(error: unknown, status: TripStatus | undefined): boolean {
  if (status === "cancelled") return true;
  const e = error as { status?: unknown; data?: { code?: unknown } | null } | null;
  if (typeof e?.status !== "number" || e.status < 400 || e.status >= 500) return false;
  // Without a reason it can also mean "finished already".
  return status === "in_progress" || typeof e.data?.code === "string";
}
