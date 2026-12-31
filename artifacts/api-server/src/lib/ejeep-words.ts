import type { FixedLoopCancelReason } from "@workspace/db";
import { manilaDate, manilaWords } from "./manila-time";

/**
 * What passengers and the driver of the e-jeep read on their phone when the
 * office changes something. Never a typed text, and never a name. The office
 * sees the same sentences before it sends them (artifacts/dashboard/src/lib/ejeep-words.ts,
 * whose test compares both files).
 */
export type Message = { title: string; body: string };
/** As in fixed_loop_runs. */
export type TripTime = { departureAt: Date; direction: string; serviceDate: string };

const REASON: Record<FixedLoopCancelReason, string> = {
  broken: "The e-jeep is broken.",
  weather: "The weather is too bad.",
  road_closed: "The road is closed.",
  no_driver: "There is no driver.",
  holiday: "It is a holiday.",
  other: "The office had to cancel it.",
};

const sentences = (...parts: (string | false | null)[]) => parts.filter(Boolean).join(" ");
const isToday = (trip: TripTime, now: Date) => trip.serviceDate === manilaDate(now);
const clockOf = (trip: TripTime) => manilaWords(trip.departureAt).clock;
const townOf = (trip: TripTime) => (trip.direction === "to_asc" ? "Luna" : "Pudtol");
/** " on Thu, Dec 31", or nothing when it is today. */
const onDay = (trip: TripTime, now: Date) => (isToday(trip, now) ? "" : ` on ${manilaWords(trip.departureAt).weekday}`);
/** "The 11:30 AM e-jeep to Luna on Thu, Dec 31" */
const ride = (trip: TripTime, now: Date) => `The ${clockOf(trip)} e-jeep to ${townOf(trip)}${onDay(trip, now)}`;

/**
 * The trip is cancelled. `reason` is null when the driver did it: the app asks
 * for none. `none`: no trip of this day is left, or the e-jeep is switched off.
 */
export function rideDoesNotCome(
  trip: TripTime, reason: FixedLoopCancelReason | null, now: Date, { onBoard = false, none }: { onBoard?: boolean; none?: "day" | "off" } = {},
): Message {
  return {
    title: "E-jeep trip cancelled",
    body: sentences(
      `${ride(trip, now)} does not ${onBoard ? "leave" : "come"}.`,
      reason && REASON[reason],
      none === "off" && "The e-jeep does not run for some time.",
      none === "day" && (isToday(trip, now) ? "No more e-jeep trips today." : "No e-jeep comes on that day."),
    ),
  };
}

/** To those who still wait at a stop when the e-jeep broke down on the way. */
export function rideCannotGoOn(trip: TripTime, reason: FixedLoopCancelReason | null, now: Date): Message {
  return { title: "E-jeep trip can't go on", body: sentences(`${ride(trip, now)} can't go on.`, reason !== null && reason !== "other" && REASON[reason]) };
}

const isLate = (trip: TripTime, now: Date) => trip.departureAt <= now;

export const rideRunsAfterAll = (trip: TripTime, now: Date): Message =>
  ({ title: "E-jeep trip runs after all", body: `${ride(trip, now)} runs after all${isLate(trip, now) ? ", but late" : ""}. Your place is still yours.` });

/** `canBook`: a trip that is long late can't be booked until people get on. */
export const rideRunsAgain = (trip: TripTime, now: Date, canBook = true): Message => ({
  title: "E-jeep trip runs again",
  body: `${ride(trip, now)} runs again${canBook ? "" : ", but late"}. Your old ticket does not count. ${
    canBook ? "Book again in the app." : "You can get on without a booking when there is space."}`,
});

/** They booked a trip that had arrived long ago, because nobody had ended it. */
export const rideAlreadyOver = (trip: TripTime, now: Date): Message =>
  ({ title: "E-jeep trip cancelled", body: `${ride(trip, now)} is over already. Please book another trip.` });

/** "the 11:30 AM trip to Luna", "9 trips of today", "16 trips on Thu, Dec 31" */
function tripsOf(trips: readonly TripTime[], now: Date): string {
  const [first] = trips;
  if (trips.length === 1) return `the ${clockOf(first!)} trip to ${townOf(first!)}${onDay(first!, now)}`;
  const oneDay = trips.every((trip) => trip.serviceDate === first!.serviceDate);
  return `${trips.length} trips${oneDay ? (isToday(first!, now) ? " of today" : onDay(first!, now)) : ""}`;
}
const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

export const officeCancelled = (trips: readonly TripTime[], now: Date): Message =>
  ({ title: `E-jeep ${trips.length === 1 ? "trip" : "trips"} cancelled`, body: `The office cancelled ${tripsOf(trips, now)}.` });

/** The app takes nobody on board by itself when a trip comes back. */
const markAgain = (wereAboard: boolean) => wereAboard && "Mark again who is on board.";

export function officeRestored(trips: readonly TripTime[], now: Date, wereAboard = false): Message {
  const [noun, run, it] = trips.length === 1 ? ["trip", "runs", "it"] : ["trips", "run", "them"];
  return {
    title: `E-jeep ${noun} ${run} again`,
    body: sentences(
      `${capital(tripsOf(trips, now))} ${run} again.`,
      // The first page of the driver's app goes on to the next trip when one is 20 minutes late.
      trips.some((trip) => isLate(trip, now)) && `You find ${it} under Details, Trips.`,
      markAgain(wereAboard),
    ),
  };
}

export const officeEnded = (trip: TripTime, now: Date): Message =>
  ({ title: "E-jeep trip ended", body: `The office ended ${tripsOf([trip], now)}.` });

export const switchedOff = (): Message =>
  ({ title: "The e-jeep is switched off", body: "Passengers can't book it now. The office tells you when it runs again." });
/** One that is late is not on the first page of the app, so this names the place where all of them are. */
export const switchedOn = (wereAboard = false): Message =>
  ({ title: "The e-jeep is switched on", body: sentences("Passengers can book it again. You find your trips under Details, Trips.", markAgain(wereAboard)) });

export const driverHasIt = ({ enabled, onDuty }: { enabled: boolean; onDuty: boolean }): Message => ({
  title: "You drive the e-jeep now",
  body: !enabled ? "The e-jeep is switched off now. The office tells you when it runs again."
    : onDuty ? "Look at your trips in the app." : "Press \"Start duty\" in the app. Then you see your trips.",
});
export const driverLostIt = (onDuty: boolean): Message =>
  ({ title: "Another driver has the e-jeep now", body: onDuty ? "Please press \"End duty\" in the app." : "You don't need to do anything." });
