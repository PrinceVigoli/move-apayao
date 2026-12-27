/**
 * The rules for booking a place on the e-jeep: which trip, where to get on
 * and off, what is sent and what the server's refusals mean. Pure, so it is
 * unit tested with node:test; components/FixedLoopBookingScreen.tsx draws it.
 */
import {
  directionTown,
  formatManilaDay,
  formatManilaTime,
  type CreateFixedLoopPickupBody,
  type FixedLoopReservation,
  type FixedLoopRun,
  type FixedLoopService,
  type MapRoutesResponse,
} from "@workspace/api-client-react";
import { bookingErrorCode } from "./booking-errors";
import type { EjeepDirection } from "./live-map";
import type { MapVehiclePin } from "./map-pins";
import { gotNoReply, NO_ANSWER_TITLE, OFFLINE_ACTION_MESSAGE, offlineAwareErrorMessage } from "./offline-errors";
import { pickupsOpen } from "./old-server";
import {
  buildRouteLine,
  classifyPoint,
  MIN_RIDE_M,
  ON_ROUTE_M,
  pointAlong,
  pointFromParams,
  snapToRoute,
  walkText,
  type LatLon,
  type RouteLine,
  type RoutePoint,
} from "./route-point";
import { NO_ROAD_LINE_COPY, offeredPoints, spotLabel, type PickerPurpose } from "./route-point-copy";

/** `point` lies on the road line: that is what the server gets. */
export type OnPlace = { kind: "spot"; point: RoutePoint } | { kind: "stop"; index: number; key: string };
export type OffPlace = OnPlace | { kind: "tell_driver" };

/** Opened from Home with "Pick me up here": a tapped e-jeep, or a tapped place. */
export type EjeepStart = { runId: number; spot: null } | { runId: null; spot: LatLon };

type Params = Record<string, string | string[] | undefined>;

export function ejeepStart(params: Params): EjeepStart | null {
  if (params.pickup !== "1") return null;
  const runId = typeof params.runId === "string" ? Number(params.runId) : NaN;
  if (Number.isInteger(runId) && runId > 0) return { runId, spot: null };
  const spot = pointFromParams(params);
  return spot && { runId: null, spot };
}

export const runOpen = (run: FixedLoopRun): boolean => run.bookingOpen || pickupsOpen(run);
/** Behind the time of a departure that cannot be chosen. */
export const closedWord = (run: FixedLoopRun): string => (run.status === "cancelled" ? "Cancelled" : "Closed");
const onTheRoad = (run: FixedLoopRun): boolean => run.status === "boarding" || run.status === "on_route";

function directionLine(routes: MapRoutesResponse | undefined | null, direction: EjeepDirection): RouteLine | null {
  const found = routes?.ejeep?.directions.find((d) => d.direction === direction);
  return found ? buildRouteLine(found.line, found.stops.map((stop) => stop.key), false) : null;
}

/** The road this trip follows, also to look at once booking is closed. */
export function tripRoad(routes: MapRoutesResponse | undefined | null, run: FixedLoopRun): RouteLine | null {
  if (run.hasRoadLine !== true) return null;
  const line = directionLine(routes, run.direction);
  // A trip that kept its old stops: the line's measures are not for them.
  const same = line?.stops.length === run.stops.length && line.stops.every((stop, i) => stop.id === run.stops[i]!.key);
  return same ? line : null;
}

/** The road to pick on for this trip, or null: then only its stops. */
export function runLine(routes: MapRoutesResponse | undefined | null, run: FixedLoopRun): RouteLine | null {
  return pickupsOpen(run) ? tripRoad(routes, run) : null;
}

export interface SpotWay {
  direction: EjeepDirection;
  town: string;
  detail: string;
}

/** The directions an e-jeep passes the spot in, near enough to walk to; else all that pass at all. */
export function spotWays(routes: MapRoutesResponse, spot: LatLon): SpotWay[] {
  const ways = (["to_asc", "to_pudtol"] as const).flatMap((direction) => {
    const line = directionLine(routes, direction);
    const point = line && offeredPoints({ line, purpose: "on" }, spot).points[0];
    if (!point) return [];
    const where = classifyPoint(point.distanceM);
    const detail = where === "on_route" ? "On the route" : `Walk ${walkText(point.distanceM)} to the route`;
    return [{ where, way: { direction, town: directionTown(direction), detail } }];
  });
  const near = ways.filter(({ where }) => where !== "far");
  return (near.length > 0 ? near : ways).map(({ way }) => way);
}

/** With the live stream the app asks only once a minute; an older answer says nothing about now. */
const ANSWER_FRESH_MS = 90_000;

/** Whether the e-jeep's place in the last answer may still be shown. */
export function positionKnown(
  answer: { offline: boolean; isError: boolean; dataUpdatedAt: number },
  nowMs: number,
): boolean {
  return !answer.offline && !answer.isError && nowMs - answer.dataUpdatedAt < ANSWER_FRESH_MS;
}

/** The server calls a position newer than this fresh. */
const FRESH_MS = 60_000;

/** The e-jeep has not passed the spot yet, by the server's rule. */
function stillAhead(line: RouteLine, spot: RoutePoint, run: FixedLoopRun, service: FixedLoopService, nowMs: number): boolean {
  if (run.status !== "on_route") return true;
  const { location } = service;
  if (location && service.activeRun?.id === run.id && Math.abs(nowMs - Date.parse(location.updatedAt)) < FRESH_MS) {
    const vehicle = snapToRoute(line, location)[0]!;
    if (vehicle.distanceM <= ON_ROUTE_M) return spot.alongM >= vehicle.alongM - ON_ROUTE_M;
  }
  const left = line.stops.slice(0, run.currentStopIndex + 1).filter((stop) => stop.pinned).at(-1);
  return !left || spot.alongM >= left.alongM;
}

/**
 * Nothing to show, and the phone could not get it. A new try clears `isError`:
 * by that alone the text and its button would come and go with every poll.
 */
export function couldNotLoad(query: {
  data: unknown;
  failureCount: number;
  isFetchedAfterMount: boolean;
  isError: boolean;
  isPending: boolean;
  fetchStatus: string;
}): boolean {
  if (query.data !== undefined) return false;
  return (
    query.failureCount > 0 ||
    query.isFetchedAfterMount ||
    query.isError ||
    (query.isPending && query.fetchStatus === "paused")
  );
}

const byDeparture = (a: FixedLoopRun, b: FixedLoopRun) => Date.parse(a.departureAt) - Date.parse(b.departureAt);

function tripForSpot(
  direction: EjeepDirection,
  spot: LatLon,
  { routes, service, runs, nowMs }: { routes: MapRoutesResponse; service: FixedLoopService; runs: FixedLoopRun[]; nowMs: number },
): FixedLoopRun | null {
  const going = [...(service.activeRun ? [service.activeRun] : []), ...runs].filter((run) => run.direction === direction);
  const moving = going.find((run) => {
    const line = onTheRoad(run) ? runLine(routes, run) : null;
    return !!line && offeredPoints({ line, purpose: "on" }, spot).points.some((point) => stillAhead(line, point, run, service, nowMs));
  });
  return moving ?? going.filter((run) => run.status === "scheduled" && runOpen(run)).sort(byDeparture)[0] ?? null;
}

export type FoundTrip =
  | { kind: "wait" }
  /** Not on this day: look at the next one. */
  | { kind: "next_day" }
  | { kind: "ask"; ways: SpotWay[] }
  | { kind: "run"; run: FixedLoopRun }
  /** The timetable, and why. `direction`: where trips were looked for. */
  | { kind: "none"; message: string; direction?: EjeepDirection };

export const CLOSED_COPY = "This trip is closed. Choose another.";
export const ROUTE_CHANGED_COPY = "The route changed. Check your spot again.";
export const PASSED_COPY = "The e-jeep has already passed there. Choose a spot ahead, or the next trip.";
/** There may be a road, but this phone did not get it, or it is not for this trip's stops. */
const ROAD_MISSING_COPY = "The road could not be shown. Choose a stop.";

/** Why somebody who wanted the map gets the stops; null while the road is loading. */
export function stopsNote(run: FixedLoopRun, road: { loading: boolean }): string | null {
  if (!runOpen(run)) return CLOSED_COPY;
  if (run.hasRoadLine !== true) return NO_ROAD_LINE_COPY;
  return road.loading ? null : ROAD_MISSING_COPY;
}

/** The trip for "Pick me up here". */
export function findTrip(input: {
  start: EjeepStart;
  /** The answer to "Going to:". */
  way: EjeepDirection | null;
  service: FixedLoopService;
  /** Of the day that is looked at; undefined while loading. */
  runs: FixedLoopRun[] | undefined;
  /**
   * What the phone kept, while a new answer is on its way: it must not be the
   * reason to say no, nor choose the trip. Only a tapped e-jeep opens at once.
   */
  oldRuns?: boolean;
  /** Undefined while loading, null when they could not be loaded. */
  routes: MapRoutesResponse | undefined | null;
  lastDay: boolean;
  nowMs: number;
}): FoundTrip {
  const found = searchTrip(input);
  const mayBeOver =
    found.kind === "none" || found.kind === "next_day" || (found.kind === "run" && input.start.runId === null);
  return input.oldRuns && mayBeOver ? { kind: "wait" } : found;
}

function searchTrip(input: Parameters<typeof findTrip>[0]): FoundTrip {
  const { start, service, runs, routes, lastDay, nowMs } = input;
  if (routes === undefined) return { kind: "wait" };
  if (start.runId !== null) {
    const { activeRun } = service;
    const run = runs?.find((r) => r.id === start.runId) ?? (activeRun?.id === start.runId ? activeRun : null);
    if (run) return runOpen(run) ? { kind: "run", run } : { kind: "none", message: CLOSED_COPY };
    if (!runs) return { kind: "wait" };
    return lastDay ? { kind: "none", message: CLOSED_COPY } : { kind: "next_day" };
  }
  if (!routes) return { kind: "none", message: ROAD_MISSING_COPY };
  const ways = spotWays(routes, start.spot);
  if (ways.length === 0) return { kind: "none", message: NO_ROAD_LINE_COPY };
  const direction = input.way ?? (ways.length === 1 ? ways[0]!.direction : null);
  if (!direction) return { kind: "ask", ways };
  if (!runs) return { kind: "wait" };
  const run = tripForSpot(direction, start.spot, { routes, service, runs, nowMs });
  if (run) return { kind: "run", run };
  return lastDay ? { kind: "none", message: "No trips to book in this direction now.", direction } : { kind: "next_day" };
}

export function nextDeparture(runs: readonly FixedLoopRun[], after: FixedLoopRun): FixedLoopRun | null {
  const later = runs.filter(
    (run) =>
      run.id !== after.id &&
      run.direction === after.direction &&
      run.status === "scheduled" &&
      runOpen(run) &&
      byDeparture(run, after) > 0,
  );
  return later.sort(byDeparture)[0] ?? null;
}

/** For a trip much later the phone's place now says nothing about where they will wait. */
export function startsHere(run: FixedLoopRun, nowMs: number): boolean {
  return Date.parse(run.departureAt) - nowMs <= 60 * 60_000;
}

/**
 * Metres along the line that getting off must come after. The place of a stop
 * without a pin is a guess, so there the last pin before it counts, as on the
 * server: a guess never refuses anything.
 */
export function alongOf(line: RouteLine, place: OnPlace): number {
  if (place.kind === "spot") return place.point.alongM;
  return line.stops.slice(0, place.index + 1).filter((stop) => stop.pinned).at(-1)?.alongM ?? 0;
}

/** The farthest a stop can be: without a pin it is somewhere before the next one. */
function farthestOf(line: RouteLine, index: number): number {
  return line.stops.slice(index).find((stop) => stop.pinned)?.alongM ?? line.lengthM;
}

const passedStop = (run: FixedLoopRun, index: number): boolean =>
  run.status === "on_route" && index <= run.currentStopIndex;

/** The trip's stops, each with why it cannot be chosen, or null. */
export function stopChoices(
  run: FixedLoopRun,
  line: RouteLine | null,
  purpose: PickerPurpose,
  on: OnPlace | null,
): { index: number; name: string; reason: string | null }[] {
  const reason = (index: number): string | null => {
    const passed = passedStop(run, index) ? "The e-jeep already passed" : null;
    if (purpose === "on") return index === run.stops.length - 1 ? "The last stop" : passed;
    if (on?.kind === "stop" && index <= on.index) return index < on.index ? "Before you get on" : "You get on here";
    if (index <= run.currentStopIndex) return passed ?? (on ? "Before you get on" : "The first stop");
    if (on?.kind !== "spot") return null;
    const ahead = line ? farthestOf(line, index) - on.point.alongM : index - on.point.afterStop;
    if (ahead <= 0) return "Before you get on";
    return line && ahead < MIN_RIDE_M ? "Too close to where you get on" : null;
  };
  return run.stops.map((stop, index) => ({ index, name: stop.name, reason: reason(index) }));
}

/**
 * Drops what no longer fits: getting off before getting on, a stop to get on
 * that the e-jeep left meanwhile, or a place that is not there any more
 * (`changed`) since an admin edited the stops or the road.
 */
export function keepPlaces(
  run: FixedLoopRun,
  line: RouteLine | null,
  on: OnPlace | null,
  off: OffPlace | null,
): { on: OnPlace | null; off: OffPlace | null; changed: boolean } {
  const there = (place: OffPlace | null): boolean => {
    if (!place || place.kind === "tell_driver") return true;
    if (place.kind === "stop") return run.stops[place.index]?.key === place.key;
    // The same metres along the road must still be the same place.
    return line !== null && pointAlong(line, place.point.alongM, place.point).distanceM < MIN_RIDE_M;
  };
  const left = on?.kind === "stop" && passedStop(run, on.index);
  const kept = { on: there(on) && !left ? on : null, off: there(off) ? off : null };
  const changed = !there(on) || !there(off);
  if (kept.on && kept.off && kept.off.kind !== "tell_driver") {
    const fits =
      kept.off.kind === "stop"
        ? stopChoices(run, line, "off", kept.on)[kept.off.index]!.reason === null
        : line !== null && kept.off.point.alongM >= alongOf(line, kept.on) + MIN_RIDE_M;
    if (!fits) kept.off = null;
  }
  return { ...kept, changed };
}

/** "seats": stop to stop with chosen seats, as before. "pickups": the server gives the places. */
export function bookingPath(run: FixedLoopRun, on: OnPlace | null, off: OffPlace | null): "seats" | "pickups" | null {
  if (!on || !off) return null;
  if (on.kind === "stop" && off.kind === "stop" && run.bookingOpen) return "seats";
  return pickupsOpen(run) ? "pickups" : null;
}

export function pickupBody(
  run: FixedLoopRun,
  on: OnPlace,
  off: OffPlace,
  people: number,
  requestId: string,
): CreateFixedLoopPickupBody {
  const place = (p: OnPlace): CreateFixedLoopPickupBody["pickup"] =>
    p.kind === "spot"
      ? { kind: "spot", lat: p.point.lat, lon: p.point.lon }
      : { kind: "stop", index: p.index, key: p.key };
  return { runId: run.id, requestId, people, pickup: place(on), dropoff: off.kind === "tell_driver" ? off : place(off) };
}

export function placeText(run: FixedLoopRun, line: RouteLine | null, place: OnPlace): string {
  if (place.kind === "stop") return run.stops[place.index]?.name ?? "";
  if (!line) return "on the route";
  // The stops may have got other places along the road since the spot was chosen.
  const { afterStop } = pointAlong(line, place.point.alongM);
  return spotLabel(line, run.stops.map((stop) => stop.name), afterStop);
}

export const CASH_COPY = "Pay the operator in cash on the e-jeep.";

export function reviewText(input: {
  run: FixedLoopRun;
  line: RouteLine | null;
  on: OnPlace;
  off: OffPlace;
  people: number;
  /** Chosen seats; both empty when the server gives the places. */
  seats: readonly number[];
  standing: readonly number[];
}): string {
  const { run, line, on, off, seats, standing } = input;
  const getOff =
    off.kind === "tell_driver"
      ? "you will tell the driver. Your place is kept until the last stop."
      : placeText(run, line, off);
  return [
    `Going to ${directionTown(run.direction)} · ${formatManilaDay(run.serviceDate)} · ${formatManilaTime(run.departureAt)}`,
    `Get on: ${placeText(run, line, on)}`,
    `Get off: ${getOff}`,
    ...(seats.length > 0 ? [`Seats: ${seats.join(", ")}`] : []),
    ...(standing.length > 0 ? [`Standing: ${standing.map((n) => `S${n}`).join(", ")}`] : []),
    ...(seats.length + standing.length === 0 ? [`People: ${input.people}`] : []),
    CASH_COPY,
  ].join("\n");
}

/** They still have the place, or are on board. */
export function ticketStillOpen(status: FixedLoopReservation["status"]): boolean {
  return status === "confirmed" || status === "boarded";
}

/** What a button after a refusal does. */
export type NextStep =
  | "stops"
  | "start_over"
  | "pick_again"
  | "next_trip"
  | "choose_trip"
  | "other_way"
  | "ticket"
  | "tickets";

export interface BookingProblem {
  title: string;
  message: string;
  buttons: { label: string; step: NextStep }[];
  /** The dot the server moved, to check on the map. */
  dot: { purpose: PickerPurpose; point: LatLon } | null;
}

/** Which of the two spots the server found too far: the one that is that far from `nearest`. */
function farSpot(on: OnPlace, off: OffPlace, nearest: LatLon & { distanceM: number }): PickerPurpose {
  const miss = (place: OffPlace): number => {
    if (place.kind !== "spot") return Infinity;
    const north = (place.point.lat - nearest.lat) * 111_195;
    const east = (place.point.lon - nearest.lon) * 111_195 * Math.cos((nearest.lat * Math.PI) / 180);
    return Math.abs(Math.hypot(north, east) - nearest.distanceM);
  };
  return miss(off) < miss(on) ? "off" : "on";
}

/** What to say, and where to go, when a booking did not work. `unanswered`: a try for this same place had no answer, so it may be booked. */
export function bookingProblem(
  error: unknown,
  context: { next: FixedLoopRun | null; on: OnPlace; off: OffPlace; unanswered: boolean },
): BookingProblem {
  const { next, on, off, unanswered } = context;
  const say = (message: string, ...buttons: BookingProblem["buttons"]): BookingProblem => ({
    title: "Could not confirm your place",
    message,
    buttons,
    dot: null,
  });
  const myReservations = { label: "E-jeep tickets", step: "tickets" } as const;
  if (gotNoReply(error)) {
    if (!unanswered) return say(OFFLINE_ACTION_MESSAGE);
    const words = "The signal may be weak. If your place is booked, it is in My rides, under E-jeep tickets. If not, try again.";
    return { ...say(words, myReservations), title: NO_ANSWER_TITLE };
  }

  const nextTime = next && formatManilaTime(next.departureAt);
  const useNext = nextTime ? [{ label: `Use the ${nextTime} trip`, step: "next_trip" as const }] : [];
  const chooseTrip = { label: "Choose another trip", step: "choose_trip" } as const;
  const startOver = say(ROUTE_CHANGED_COPY, { label: "Check your spot", step: "start_over" });

  switch (bookingErrorCode(error)) {
    case "NO_ROAD_LINE":
      return say(NO_ROAD_LINE_COPY, { label: "Choose a stop", step: "stops" });
    case "TOO_FAR_FROM_ROUTE": {
      const nearest = (error as { data?: { nearest?: LatLon & { distanceM: number } } }).data?.nearest;
      if (!nearest || !Number.isFinite(nearest.lat) || !Number.isFinite(nearest.lon)) return startOver;
      const dot = { purpose: farSpot(on, off, nearest), point: { lat: nearest.lat, lon: nearest.lon } };
      return { ...say("We moved the dot onto the route. Check it."), dot };
    }
    case "STOPS_CHANGED":
      return startOver;
    case "ALREADY_PASSED":
      return say(
        PASSED_COPY,
        { label: "Choose a spot ahead", step: "pick_again" },
        ...(useNext.length > 0 ? useNext : [chooseTrip]),
      );
    case "WRONG_WAY":
      return say("This trip goes the other way.", { label: "See trips going there", step: "other_way" });
    case "FULL":
      return say(
        nextTime ? `The e-jeep is full. Next trip leaves at ${nextTime}.` : "The e-jeep is full.",
        ...useNext,
        chooseTrip,
      );
    case "PICKUP_CLOSED":
      return say(CLOSED_COPY, chooseTrip);
    case "ALREADY_BOOKED":
      return say("You already have a place on this trip.", { label: "See my ticket", step: "ticket" });
  }
  if ((error as { status?: unknown } | null)?.status === 429) return say("Too many tries. Wait a minute, then try again.");
  return say(
    offlineAwareErrorMessage(error, "Check your connection and your reservations before trying again."),
    myReservations,
  );
}

export function ejeepPin({ location }: Pick<FixedLoopService, "location">): MapVehiclePin | null {
  return (
    location && {
      id: "ejeep",
      kind: "ejeep",
      latitude: location.lat,
      longitude: location.lon,
      label: "E-jeep",
      accessibilityLabel: "E-jeep",
    }
  );
}
