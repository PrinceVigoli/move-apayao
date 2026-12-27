/**
 * The e-jeep driver's home: which trip it shows, its one main button for each
 * state, and what the strips, the pill and the notices say. The taps that
 * change a trip: lib/run-taps-core.ts.
 *
 * Pure (no React Native import) so it runs under node:test.
 */
import {
  directionShort,
  formatManilaDay,
  formatManilaTime,
  type FixedLoopReservation,
  type FixedLoopRun,
  type FixedLoopRunLoad,
} from "@workspace/api-client-react";
import type { DataView } from "./lgu-signal";
import { distanceText, metersAhead, metresToDrive, stopPoint, type LguMapStop } from "./lgu-map";
import type { MapPoint } from "./map-region";
import { OFFLINE_ACTION_MESSAGE, offlineAwareErrorMessage } from "./offline-errors";
import { peopleText } from "./people-text";
import { projectRun, type RunTap } from "./run-taps-core";
import { DUTY_CHECKING } from "./shown-duty";
import { NO_ANSWER_MESSAGE, withinTime } from "./within-time";

type Status = FixedLoopRun["status"];
/** The parts of a trip that this screen needs. */
export type EjeepRun = Pick<
  FixedLoopRun,
  "id" | "status" | "departureAt" | "direction" | "stops" | "currentStopIndex"
>;

const MINUTE = 60_000;
/** A trip that has not left yet stays "next" this long after its time. */
const LATE_KEPT_MS = 20 * MINUTE;
/** The server opens boarding this long before the departure. */
const BOARDING_OPENS_MS = 30 * MINUTE;

const departure = (run: Pick<EjeepRun, "departureAt">) => Date.parse(run.departureAt);

export const isUnderWay = (status: Status | null | undefined): boolean =>
  status === "boarding" || status === "on_route";
export const isOver = (status: Status | null | undefined): boolean =>
  status === "completed" || status === "cancelled";

/** "4:00 PM · Pudtol → ASC" */
export const tripName = (run: Pick<EjeepRun, "departureAt" | "direction">): string =>
  `${formatManilaTime(run.departureAt)} · ${directionShort(run.direction)}`;

/** The first name; a booking without a name still needs a word. */
export const firstName = (name: string | null | undefined): string => name?.trim().split(/\s+/)[0] || "Passenger";

// --- Which trip ----------------------------------------------------------------------------

/** The day's trips, with the arrivals that are still only on this phone. */
export function runsWithTaps<R extends EjeepRun>(runs: readonly R[], taps: readonly RunTap[]): R[] {
  return runs.map((run) => {
    const arrivals = taps.filter((tap) => tap.runId === run.id && tap.kind === "arrive");
    if (arrivals.length === 0) return run;
    const { status, currentStopIndex } = projectRun({ run, reservations: [] }, arrivals);
    return { ...run, status, currentStopIndex };
  });
}

/** The trip under way, else the next one. `late`: its time is over, but it can still leave. */
export function pickRun(runs: readonly EjeepRun[], nowMs: number): { id: number; late: boolean } | null {
  const active = runs.find((run) => isUnderWay(run.status));
  if (active) return { id: active.id, late: false };
  const next = runs
    .filter((run) => run.status === "scheduled" && departure(run) >= nowMs - LATE_KEPT_MS)
    .sort((a, b) => departure(a) - departure(b))[0];
  return next ? { id: next.id, late: isLate(next, nowMs) } : null;
}

export const isLate = (run: Pick<EjeepRun, "status" | "departureAt">, nowMs: number): boolean =>
  run.status === "scheduled" && nowMs >= departure(run) + MINUTE;

export function nextRunAfter<R extends EjeepRun>(runs: readonly R[], run: Pick<EjeepRun, "id">, nowMs: number): R | null {
  const others = runs.filter((other) => other.id !== run.id);
  const next = pickRun(others, nowMs);
  return others.find((other) => other.id === next?.id) ?? null;
}

/**
 * The trip on the screen. The buttons are always for the trip under way: a
 * trip the driver only looks at shows while Details is open. `kept`: the trip
 * just driven, which stays until "Next trip".
 */
export function shownTripId(i: {
  /** Today's trips. */
  runs: readonly EjeepRun[];
  /** Chosen in Details; may be of another day. */
  chosen: number | null;
  kept: number | null;
  sheetOpen: boolean;
  nowMs: number;
}): number | null {
  if (i.sheetOpen && i.chosen !== null) return i.chosen;
  const next = pickRun(i.runs, i.nowMs);
  if (i.runs.some((run) => run.id === next?.id && isUnderWay(run.status))) return next!.id;
  if (i.runs.some((run) => run.id === i.chosen && run.status === "scheduled")) return i.chosen;
  return i.kept ?? next?.id ?? null;
}

export type EjeepTripState = "off_duty" | "no_run" | "scheduled" | "boarding" | "on_route" | "finished";

/** Off duty in the middle of a trip, the trip stays: people still get on and off. */
export function ejeepTripState(i: { onDuty: boolean; status: Status | null }): EjeepTripState {
  if (i.status === "boarding" || i.status === "on_route") return i.status;
  if (isOver(i.status)) return "finished";
  if (!i.onDuty) return "off_duty";
  return i.status === null ? "no_run" : "scheduled";
}

const opensMs = (run: Pick<EjeepRun, "departureAt">) => departure(run) - BOARDING_OPENS_MS;
const boardingOpens = (run: Pick<EjeepRun, "departureAt">) =>
  `Boarding opens ${formatManilaTime(new Date(opensMs(run)).toISOString())}`;

/** By the phone's clock, so only a hint: the server decides. */
export function timeHint(run: Pick<EjeepRun, "status" | "departureAt">, nowMs: number): string | null {
  if (run.status === "scheduled" && nowMs < opensMs(run)) return boardingOpens(run);
  if (run.status === "boarding" && nowMs < departure(run)) return `You can leave at ${formatManilaTime(run.departureAt)}`;
  return null;
}

// --- The buttons -----------------------------------------------------------------------------

export type EjeepMainAction = "start_duty" | "end_duty" | "boarding" | "start" | "arrive" | "next_trip";

export interface EjeepBarInput {
  state: EjeepTripState;
  onDuty: boolean;
  /** Not known yet whether the driver is on duty: no duty button. */
  checking?: boolean;
  run: EjeepRun | null;
  /** null: the trip's passenger list was never loaded. */
  load: FixedLoopRunLoad | null;
  nextRun: EjeepRun | null;
  nowMs: number;
  /** The office has the e-jeep service switched on. */
  serviceOn: boolean;
  /** The e-jeep is well past the next stop (`pastNextStop`). */
  pastStop: boolean;
  /** From `isDayOver`. */
  dayOver: boolean;
}

export interface EjeepBar {
  /** The one main button; null at a last stop that was reached. `toggle`: it is the on/off switch of the duty. */
  main: {
    action: EjeepMainAction;
    title: string;
    toggle: boolean;
    slim: boolean;
    highlighted: boolean;
    disabled: boolean;
  } | null;
  /** "− 1" and "+ 1". Only the count locks them, never GPS or the signal. */
  hops: { onTitle: string; onDisabled: boolean; offDisabled: boolean; note: string | null } | null;
  /** One line above the buttons. */
  hint: string | null;
  /** The small duty button. */
  duty: "start_duty" | "end_duty" | null;
}

export const SERVICE_OFF_HINT = "The e-jeep service is switched off. Ask the MOVE office.";

const NO_MORE_TRIPS = "No more trips today";

/** On duty after the last trip of the day. Not when today's trips are not known, or there were none. */
export function isDayOver(i: {
  state: EjeepTripState;
  onDuty: boolean;
  /** Today's trips. */
  runs: readonly EjeepRun[];
  run: Pick<EjeepRun, "id"> | null;
  view: DataView;
  nowMs: number;
}): boolean {
  if (!i.onDuty || (i.state !== "no_run" && i.state !== "finished")) return false;
  const others = i.runs.filter((other) => other.id !== i.run?.id);
  return pickRun(others, i.nowMs) === null && noTripText({ view: i.view, trips: i.runs.length }) === NO_MORE_TRIPS;
}

function hopButtons(load: FixedLoopRunLoad | null): EjeepBar["hops"] {
  const full = load?.full ?? false;
  const kept = load && full ? load.capacity - load.onBoard : 0;
  return {
    onTitle: full ? "Full" : "＋ 1 hopped on",
    onDisabled: full,
    offDisabled: load?.onBoard === 0,
    note: kept > 0 ? (kept === 1 ? "1 place is kept for a booking" : `${kept} places are kept for bookings`) : null,
  };
}

export function ejeepBar(i: EjeepBarInput): EjeepBar {
  const bar = barFor(i);
  if (!i.checking) return bar;
  const isDuty = bar.main?.action === "start_duty" || bar.main?.action === "end_duty";
  return { ...bar, main: isDuty ? null : bar.main, duty: null };
}

function barFor(i: EjeepBarInput): EjeepBar {
  const main = (action: EjeepMainAction, title: string, over: Partial<NonNullable<EjeepBar["main"]>> = {}) => ({
    action,
    title,
    toggle: false,
    slim: false,
    highlighted: true,
    disabled: false,
    ...over,
  });
  const startDuty = main("start_duty", "Start duty", { toggle: true });
  const onDuty = main("end_duty", "On duty", { toggle: true, highlighted: false });
  const bar: EjeepBar = { main: null, hops: null, hint: null, duty: null };
  if (i.dayOver) return { ...bar, main: main("end_duty", "End duty"), hint: NO_MORE_TRIPS };

  switch (i.state) {
    case "off_duty":
      return { ...bar, main: startDuty };
    case "no_run":
      return { ...bar, main: onDuty };
    case "scheduled":
      return {
        ...bar,
        main: main("boarding", "Open boarding", { disabled: !i.serviceOn }),
        hint: !i.serviceOn ? SERVICE_OFF_HINT : i.run && timeHint(i.run, i.nowMs),
        duty: "end_duty",
      };
    case "boarding":
      return {
        ...bar,
        // Without duty nobody can see the e-jeep, so that comes before leaving.
        main: i.onDuty ? main("start", "Start trip") : startDuty,
        hops: hopButtons(i.load),
        hint: i.run && timeHint(i.run, i.nowMs),
      };
    case "on_route": {
      const next = i.run ? i.run.currentStopIndex + 1 : 0;
      const stop = i.run?.stops[next];
      const last = next === (i.run?.stops.length ?? 0) - 1;
      return {
        ...bar,
        main: stop
          ? main("arrive", `Arrived at ${stop.name}${last ? " · End trip" : ""}`, { slim: true, highlighted: i.pastStop })
          : null,
        hops: hopButtons(i.load),
        duty: i.onDuty ? null : "start_duty",
      };
    }
    case "finished": {
      if (!i.nextRun) return { ...bar, main: i.onDuty ? onDuty : startDuty };
      // One line on a phone: with "late" there is no room for the direction, which shows after the tap.
      const next = isLate(i.nextRun, i.nowMs) ? `${formatManilaTime(i.nextRun.departureAt)}, late` : tripName(i.nextRun);
      return {
        ...bar,
        main: main("next_trip", `Next trip: ${next}`),
        duty: i.onDuty ? "end_duty" : null,
      };
    }
  }
}

/** Changes when another button comes under the finger, for `useTouchGuard`: the duty can change it in the same state. */
export const barKey = (runId: number | null, state: EjeepTripState, bar: EjeepBar): string =>
  [runId, state, bar.main?.action, bar.duty].join("|");

/** A button that has just taken another one's place ignores the end of a double tap. */
const GUARD_MS = 600;
export const acceptsTouch = (shownAtMs: number, nowMs: number): boolean => nowMs - shownAtMs >= GUARD_MS;

// --- What it says ------------------------------------------------------------------------------

export function ejeepStrips(i: {
  state: EjeepTripState;
  run: EjeepRun | null;
  late: boolean;
  load: FixedLoopRunLoad | null;
  /** False on a server that never got the hops: then the total is not known. */
  counted: boolean;
  next: { text: string } | null;
  notMarked: number;
  /** From `peopleBooked`. */
  booked: number | null;
  /** Instead of a next trip. */
  noTrip: string;
  hasNextRun: boolean;
  /** From `isDayOver`: the line above the button says that there is no next trip. */
  dayOver: boolean;
}): { key: string; label: string; warning?: string; value: string }[] {
  const nextTrip = {
    key: "trip",
    label: "Next trip",
    warning: i.late ? "Late" : undefined,
    value: i.run && !isOver(i.run.status) ? tripName(i.run) : i.noTrip,
  };
  if (i.state === "boarding" || i.state === "on_route") {
    const strips = [{ key: "on-board", label: "On board", value: i.load ? `${i.load.onBoard} of ${i.load.capacity}` : "–" }];
    const next = [i.next?.text, i.notMarked > 0 ? `${i.notMarked} not marked` : null].filter(Boolean).join("\n");
    return next ? [...strips, { key: "next", label: "Next", value: next }] : strips;
  }
  if (i.state !== "finished" || !i.run) {
    if (i.dayOver) return [];
    if (i.booked === null) return [nextTrip];
    return [nextTrip, { key: "booked", label: "Booked", value: i.booked === 0 ? "Nobody yet" : peopleText(i.booked) }];
  }
  const cancelled = i.run.status === "cancelled";
  const carried = !cancelled && i.counted ? i.load?.carried : undefined;
  const over = {
    key: "over",
    label: cancelled ? "Trip cancelled" : "Trip finished",
    value: carried === undefined ? tripName(i.run) : `${carried} ${carried === 1 ? "passenger" : "passengers"}`,
  };
  return i.hasNextRun || i.dayOver ? [over] : [over, nextTrip];
}

/** In place of a next trip. "No trips" only when the server said so. */
export function noTripText(i: { view: DataView; trips: number }): string {
  if (i.view === "no_signal" || (i.view === "saved" && i.trips === 0)) return "No signal. Trips will show when it's back.";
  if (i.view === "loading") return "Loading trips…";
  if (i.view === "error") return "Trips could not be loaded.";
  return i.trips > 0 ? NO_MORE_TRIPS : "No trips today";
}

export function ejeepPill(i: {
  state: EjeepTripState;
  onDuty: boolean;
  checking?: boolean;
  noSignal: boolean;
  direction: string | null;
}): {
  dot: "on" | "off";
  tone: "normal" | "warning";
  text: string;
  a11y: string;
} {
  const duty = i.checking ? DUTY_CHECKING : i.onDuty ? "On duty" : "Off duty";
  const underWay = i.state === "boarding" || i.state === "on_route";
  const word = !i.onDuty ? duty : i.state === "boarding" ? "Boarding" : "Running";
  const text = underWay && i.direction ? `${word} · ${directionShort(i.direction)}` : duty;
  return {
    dot: i.onDuty ? "on" : "off",
    tone: i.noSignal ? "warning" : "normal",
    text: i.noSignal ? `No signal · ${text}` : text,
    a11y: `${i.noSignal ? "No signal. " : ""}${text}. Opens the trip details.`,
  };
}

/** The Undo bar. Bookings are not joined: Undo is only for the last one. */
export function undoText({ tap, count }: { tap: RunTap; count: number }): string {
  switch (tap.kind) {
    case "on":
      return `${count} hopped on`;
    case "off":
      return `${count} got off`;
    case "board":
      return `${firstName(tap.name)} hopped on`;
    case "no_show":
      return `${firstName(tap.name)} not here`;
    case "arrive":
      return `Arrived at ${tap.toName}`;
  }
}

export type EjeepHomeNotice =
  | "refused"
  | "error"
  | "lost"
  | "location_off"
  | "waiting"
  | "refresh_failed"
  | "always_location"
  | "no_position";

/** The one notice over the map. */
export function ejeepHomeNotice(i: {
  refused: boolean;
  error: boolean;
  lost: boolean;
  locationOff: boolean;
  waiting: boolean;
  refreshFailed: boolean;
  needsAlwaysLocation: boolean;
  isOnline: boolean;
  positionKnown: boolean;
}): EjeepHomeNotice | null {
  if (i.refused) return "refused";
  if (i.error) return "error";
  if (i.lost) return "lost";
  if (i.locationOff) return "location_off";
  if (i.waiting) return "waiting";
  if (i.refreshFailed) return "refresh_failed";
  if (i.needsAlwaysLocation) return "always_location";
  return i.isOnline || i.positionKnown ? null : "no_position";
}

// --- Bookings and stops --------------------------------------------------------------------------

export type Booking = Pick<
  FixedLoopReservation,
  "id" | "status" | "seats" | "standing" | "pickupIndex" | "passengerName" | "pickup"
>;

export const placesOf = (booking: Pick<Booking, "seats" | "standing">): number =>
  booking.seats.length + booking.standing.length;

export const peopleIn = (bookings: readonly Pick<Booking, "seats" | "standing">[]): number =>
  bookings.reduce((sum, booking) => sum + placesOf(booking), 0);

/** Everyone whose booking is still open. Null: the trip's list was never loaded on this phone. */
export const peopleBooked = (bookings: readonly Booking[] | undefined): number | null =>
  bookings ? peopleIn(bookings.filter((booking) => booking.status === "confirmed")) : null;

/** Booked on the road, not at a stop. An old server knows only stops. */
const onRoad = (booking: Booking) => booking.pickup?.kind === "spot";

interface OnTheWay<B extends Booking> {
  run: Pick<EjeepRun, "status" | "stops" | "currentStopIndex">;
  reservations: readonly B[];
  /** The road; null when only dashes are known. */
  line: readonly MapPoint[] | null;
  me: MapPoint | null;
}

const aheadTo = (i: Pick<OnTheWay<Booking>, "line" | "me">, place: { lat?: number | null; lon?: number | null } | undefined) => {
  const target = place && stopPoint(place);
  return i.me && target ? metersAhead(i.line, i.me, target) : null;
};

/** Without a position, or without a road, only the stops say what is behind. */
const passed = (i: OnTheWay<Booking>, booking: Booking) =>
  i.me && i.line ? (aheadTo(i, booking.pickup)?.passed ?? false) : booking.pickupIndex < i.run.currentStopIndex;

/** The strip "Next": a passenger on the road before the next stop, else that stop. */
export function nextOnRoute<B extends Booking>(i: OnTheWay<B>): { text: string; booking: B | null } | null {
  const target = i.run.status === "boarding" ? i.run.currentStopIndex : i.run.currentStopIndex + 1;
  const stop = i.run.stops[target];
  if (!stop) return null;
  const open = i.reservations.filter((booking) => booking.status === "confirmed");
  const waiting = open.filter((booking) => onRoad(booking) && !passed(i, booking));

  const toStop = aheadTo(i, stop);
  const nearest = waiting
    .flatMap((booking) => {
      const way = aheadTo(i, booking.pickup);
      return way ? [{ booking, m: way.m }] : [];
    })
    .sort((a, b) => a.m - b.m)[0];
  if (nearest) {
    // A stop without a map pin: only its number says who comes before it.
    const first = toStop ? toStop.passed || nearest.m <= toStop.m : nearest.booking.pickupIndex < target;
    if (first) {
      const name = firstName(nearest.booking.passengerName);
      const way = distanceText(nearest.m);
      // Without the road, the straight distance: they may be behind.
      const far = `${way} ${i.line ? "ahead" : "away"}`;
      return { text: `${name} · ${way === "here" ? way : far}`, booking: nearest.booking };
    }
  }

  const booked = peopleIn([
    ...open.filter((booking) => !onRoad(booking) && booking.pickupIndex === target),
    ...waiting.filter((booking) => booking.pickupIndex < target),
  ]);
  const m = metresToDrive(toStop);
  const text = [`${target + 1} · ${stop.name}`, m === null ? null : distanceText(m), booked > 0 ? `${booked} booked` : null];
  return { text: text.filter(Boolean).join(" · "), booking: null };
}

/** Booked passengers at or behind the e-jeep that nobody answered. Before it leaves they may still come. */
export function unmarkedBookings<B extends Booking>(i: OnTheWay<B>): B[] {
  if (i.run.status !== "on_route") return [];
  return i.reservations.filter(
    (booking) =>
      booking.status === "confirmed" &&
      (onRoad(booking) ? passed(i, booking) : booking.pickupIndex <= i.run.currentStopIndex),
  );
}

/** Past the next stop by more than this, "Arrived" was forgotten. */
const PAST_STOP_M = 150;

export function pastNextStop(i: Omit<OnTheWay<Booking>, "reservations">): boolean {
  if (i.run.status !== "on_route" || !i.line) return false;
  const way = aheadTo(i, i.run.stops[i.run.currentStopIndex + 1]);
  return !!way?.passed && way.m > PAST_STOP_M;
}

/** The trip's stops as pins. One without a map pin keeps its number but is not drawn. */
export function ejeepLguStops(run: EjeepRun, reservations: readonly Booking[]): LguMapStop[] {
  const now = run.currentStopIndex;
  const left = run.status === "on_route" || isOver(run.status);
  return run.stops.flatMap((stop, index) => {
    const coordinate = stopPoint(stop);
    if (!coordinate) return [];
    const booked = peopleIn(
      reservations.filter((booking) => booking.status === "confirmed" && booking.pickupIndex === index && !onRoad(booking)),
    );
    return {
      key: stop.key,
      ordinal: index + 1,
      coordinate,
      title: stop.name,
      state: index === (left ? now + 1 : now) ? "next" : index < now ? "passed" : index === now ? "lastReached" : "later",
      badge: booked || null,
    };
  });
}

// --- Trip details -----------------------------------------------------------------------------------

export type SheetBooking = Booking &
  Pick<FixedLoopReservation, "dropoffIndex" | "pickupName" | "dropoffName" | "dropoff" | "source" | "noShowSource">;
export type PassengerAction = "board" | "no_show" | "off";

export interface PassengerRow<B> {
  booking: B;
  name: string;
  /** "Between stops 3 and 4 → ASC" */
  place: string;
  seats: string;
  state: string;
  actions: PassengerAction[];
  /** The newest tap was for this passenger, and can still be taken back. */
  undo: boolean;
}

const seatNumbers = (seats: readonly number[]) => seats.map((seat) => String(seat).padStart(2, "0")).join(", ");

/** "Seats 07, 08 · Standing 1" */
export function seatNames(booking: Pick<Booking, "seats" | "standing">): string {
  return [
    booking.seats.length > 0 ? `${booking.seats.length === 1 ? "Seat" : "Seats"} ${seatNumbers(booking.seats)}` : null,
    booking.standing.length > 0 ? `Standing ${booking.standing.join(", ")}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The numbers are the ones on the map. A stop without a map pin has none there: then the server's words. */
export function pickupText(booking: Pick<SheetBooking, "pickup" | "pickupName">, stops: EjeepRun["stops"]): string {
  const { pickup } = booking;
  if (pickup?.kind !== "spot") return booking.pickupName;
  const { segment } = pickup;
  const onMap = (index: number) => !!stops[index] && stopPoint(stops[index]) !== null;
  return segment !== null && onMap(segment) && onMap(segment + 1)
    ? `Between stops ${segment + 1} and ${segment + 2}`
    : pickup.label;
}

const dropoffText = ({ dropoff, dropoffName }: SheetBooking): string =>
  dropoff?.kind === "tell_driver" ? "passenger will tell you" : dropoff?.kind === "spot" ? dropoff.label : dropoffName;

export const passengerName = (booking: Pick<SheetBooking, "passengerName" | "source">): string =>
  booking.passengerName?.trim() || (booking.source === "walk_in" ? "Walk-in" : "Passenger");

function stateText(booking: SheetBooking): string {
  switch (booking.status) {
    case "confirmed":
      return "Booked";
    case "boarded":
      return "On board";
    case "completed":
      return "Got off";
    case "no_show":
      // The driver never said "Not here": the trip ended first.
      return booking.noShowSource === "run_end" ? "Not marked" : "Not here";
    case "cancelled":
      return "Cancelled";
  }
}

/** Nothing is offered for a trip whose list was never loaded (`rules` null). */
export function passengerActions(
  run: Pick<EjeepRun, "status" | "currentStopIndex">,
  booking: Pick<Booking, "status" | "pickupIndex">,
  rules: { boardsAnywhere: boolean } | null,
): PassengerAction[] {
  if (!rules || !isUnderWay(run.status)) return [];
  if (booking.status === "boarded") return ["off"];
  // "Not here" by mistake. An old server does not take it back.
  if (booking.status === "no_show") return rules.boardsAnywhere ? ["board"] : [];
  if (booking.status !== "confirmed") return [];
  const actions: PassengerAction[] = [];
  if (rules.boardsAnywhere || booking.pickupIndex === run.currentStopIndex) actions.push("board");
  if (run.status === "on_route" && (rules.boardsAnywhere || booking.pickupIndex <= run.currentStopIndex)) {
    actions.push("no_show");
  }
  return actions;
}

/** "Seat 07" · "2 people · Seats 07, 08" */
export function seatText(booking: Pick<Booking, "seats" | "standing">): string {
  const people = placesOf(booking);
  return people > 1 ? `${people} people · ${seatNames(booking)}` : seatNames(booking);
}

/**
 * The passengers in Details. The one just tapped stays where it was, with
 * "Undo" (`before`: its status on the server), so no other row moves under the
 * finger.
 */
export function sheetPassengers<B extends SheetBooking>(i: {
  run: Pick<EjeepRun, "status" | "stops" | "currentStopIndex">;
  reservations: readonly B[];
  rules: { boardsAnywhere: boolean } | null;
  justTapped: { tap: RunTap; before: B["status"] | null } | null;
}): { groups: { key: string; title: string; rows: PassengerRow<B>[] }[]; done: PassengerRow<B>[] } {
  const { run } = i;
  const tappedId = i.justTapped && "reservationId" in i.justTapped.tap ? i.justTapped.tap.reservationId : undefined;
  const isTapped = (booking: B) => booking.id === tappedId;
  // People of one booking get off one after the other: the next one need not wait until Undo is gone.
  const nextOff = (booking: B) => i.justTapped?.tap.kind === "off" && booking.status === "boarded";
  const place = (booking: B) => (isTapped(booking) && i.justTapped?.before) || booking.status;
  const rows = (bookings: B[]): PassengerRow<B>[] =>
    bookings.map((booking) => ({
      booking,
      name: passengerName(booking),
      place: `${pickupText(booking, run.stops)} → ${dropoffText(booking)}`,
      seats: seatText(booking),
      state: stateText(booking),
      actions: isTapped(booking) && !nextOff(booking) ? [] : passengerActions(run, booking, i.rules),
      undo: isTapped(booking),
    }));

  const waiting = i.reservations
    .filter((booking) => place(booking) === "confirmed")
    .sort((a, b) => a.pickupIndex - b.pickupIndex);
  const boarded = i.reservations
    .filter((booking) => place(booking) === "boarded")
    .sort((a, b) => a.dropoffIndex - b.dropoffIndex);
  // Before boarding opens there is no "now".
  const upTo = run.status === "on_route" ? run.currentStopIndex + 1 : run.status === "boarding" ? run.currentStopIndex : -1;
  const later = waiting.filter((booking) => booking.pickupIndex > upTo);
  const laterStops = [...new Set(later.map((booking) => booking.pickupIndex))];
  const groups = [
    {
      key: "now",
      title: run.status === "boarding" ? "To get on now" : "To get on now and next",
      rows: rows(waiting.filter((booking) => booking.pickupIndex <= upTo)),
    },
    { key: "on-board", title: "On board", rows: rows(boarded) },
    ...laterStops.map((index) => ({
      key: `stop-${index}`,
      title: `To get on at ${index + 1} · ${run.stops[index]?.name ?? later.find((b) => b.pickupIndex === index)?.pickupName}`,
      rows: rows(later.filter((booking) => booking.pickupIndex === index)),
    })),
  ];
  return {
    groups: groups.filter((group) => group.rows.length > 0),
    done: rows(i.reservations.filter((booking) => place(booking) !== "confirmed" && place(booking) !== "boarded")),
  };
}

/** "Cancel this trip" is for the trip in Details, which may be another one than on Home. */
export function cancelTripQuestion(
  run: Pick<FixedLoopRun, "departureAt" | "direction" | "serviceDate">,
  today: string,
): { title: string; body: string } {
  const day = run.serviceDate === today ? "" : `${formatManilaDay(run.serviceDate)} · `;
  return {
    title: "Cancel this trip?",
    body: `${day}${tripName(run)}. Do this only when nobody is on board. Every booking on this trip will be cancelled.`,
  };
}

/** "End this trip", before the last stop. */
export function endTripQuestion(i: { load: FixedLoopRunLoad | null; openBookings: number }): { title: string; body: string } {
  const onBoard = i.load?.onBoard;
  return {
    title: "End this trip?",
    body: [
      onBoard === 0
        ? "Nobody is on board."
        : `${onBoard === undefined ? "" : `${onBoard === 1 ? "1 person is" : `${onBoard} people are`} still on board. `}End it only when everyone has got off.`,
      i.openBookings > 0 ? `${i.openBookings === 1 ? "1 booking" : `${i.openBookings} bookings`} not marked will be closed.` : null,
      "You can't open this trip again.",
    ]
      .filter(Boolean)
      .join(" "),
  };
}

// --- Boarding, start and cancel ----------------------------------------------------------------------

/** "Too early" by the phone's clock, while its hint says that boarding is not open yet. */
export const tooEarlyText = (run: Pick<EjeepRun, "status" | "departureAt">, nowMs: number): string | null =>
  run.status === "scheduled" && nowMs < opensMs(run) ? `Too early. ${boardingOpens(run)}.` : null;

export const SAVING_LAST_TRIP = "Saving the last trip first. Try again when the signal is back.";

/**
 * Why boarding was refused. The server decides by its own clock, because this
 * phone's can be wrong; its "too early" is shown in our words. It says it for
 * a trip of an earlier day too. Only without signal the phone answers itself.
 * `early`: the answer goes when it is time.
 */
export function boardingRefusal(
  run: Pick<FixedLoopRun, "status" | "departureAt" | "serviceDate">,
  today: string,
  refused: string,
  nowMs: number,
): { text: string; early: boolean } {
  if (refused.startsWith("Open boarding within") && run.serviceDate >= today) {
    return { text: `Too early. ${boardingOpens(run)}.`, early: true };
  }
  const noSignal = refused === OFFLINE_ACTION_MESSAGE || refused === SAVING_LAST_TRIP;
  const early = noSignal ? tooEarlyText(run, nowMs) : null;
  return { text: early ?? refused, early: early !== null };
}

const CONTROL_TIMEOUT_MS = 12_000;

/**
 * A step that needs the server's answer, so it is never kept for later. The
 * waiting taps go first. `refused`: the sentence for the driver.
 */
export async function sendTripControl(i: {
  action: "boarding" | "start" | "cancel" | "finish";
  unsent: () => number;
  flush: () => Promise<boolean>;
  offline: () => boolean;
  send: () => Promise<{ run: FixedLoopRun }>;
  sendMs?: number;
}): Promise<{ run: FixedLoopRun } | { refused: string }> {
  const waiting = i.unsent() > 0;
  if (!(await i.flush())) return { refused: waiting && i.action === "boarding" ? SAVING_LAST_TRIP : OFFLINE_ACTION_MESSAGE };
  if (i.offline()) return { refused: OFFLINE_ACTION_MESSAGE };
  try {
    const answer = await withinTime(i.send(), i.sendMs ?? CONTROL_TIMEOUT_MS);
    // A Wi-Fi sign-in page also comes with status 200.
    return answer?.run?.id ? { run: answer.run } : { refused: NO_ANSWER_MESSAGE };
  } catch (error) {
    return { refused: offlineAwareErrorMessage(error, "This could not be saved. Try again.") };
  }
}
