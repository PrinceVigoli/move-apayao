/**
 * What the "Where will you get on?" and "Where will you get off?" screen says
 * and where its dot is. Pure, so it is unit tested with node:test;
 * components/RoutePointPicker.tsx draws it.
 */
import { APPROXIMATE_ACCURACY_M } from "./pickup-precision";
import {
  ASK_WITHIN_M,
  classifyPoint,
  MIN_RIDE_M,
  pickRoutePoint,
  pointAlong,
  snapToRoute,
  walkText,
  type LatLon,
  type RouteLine,
  type RoutePoint,
} from "./route-point";

export type PickerService = "ejeep" | "etrike";
export type PickerPurpose = "on" | "off";

/** The phone's own position, or a place the person tapped. */
export type PickerPlace = LatLon & { source: "gps" | "tap"; accuracyM: number | null };

export interface PickerInput {
  service: PickerService;
  purpose: PickerPurpose;
  line: RouteLine;
  /** Getting off: where they get on. */
  minAlongM?: number;
  place: PickerPlace | null;
  /** The phone is still looking for its position. */
  finding: boolean;
  /** The chosen direction: `afterStop` of one of `ways`. */
  way: number | null;
  /** The server's `directionLabel` of each stop, in driving order. E-trikes only. */
  directionLabels?: readonly (string | null)[];
  stopNames?: readonly string[];
}

export interface PickerView {
  heading: string;
  text: string | null;
  /** The spot on the route that will be sent as it is. */
  choice: { title: string; detail: string } | null;
  question: string | null;
  ways: { label: string; afterStop: number }[];
  notice: string | null;
  /** The main button; null until there is a spot to send. */
  button: string | null;
  /** Where the dot is: always on the line. */
  point: RoutePoint | null;
}

/** When a route has no line to pick on, or the server says so. */
export const NO_ROAD_LINE_COPY = "Pick-up along the road is not ready yet. Choose a stop.";

const RIDE = { ejeep: "e-jeep", etrike: "e-trike" } as const;
const HEADING = { on: "Where will you get on?", off: "Where will you get off?" } as const;
const TAP = { on: "Tap the map where you will wait.", off: "Tap the map where you will get off." } as const;
const REFUSED = {
  past_end: "The trip ends there. Tap a spot before the last stop.",
  before_pickup: "Tap a spot after the place where you get on.",
} as const;

/**
 * The places on the line that may be chosen for `from`, nearest first. An
 * open line starts at its first stop and ends at its last one: nobody gets on
 * at the last stop, and nobody gets off before they got on.
 */
export function offeredPoints(
  route: Pick<PickerInput, "line" | "purpose" | "minAlongM">,
  from: LatLon,
): { points: RoutePoint[]; refused: keyof typeof REFUSED | null } {
  const { line, purpose, minAlongM } = route;
  const passes = snapToRoute(line, from);
  // A pass much farther away is not the place that was meant.
  const meant = passes.filter((p) => p.distanceM - passes[0]!.distanceM <= ASK_WITHIN_M);
  if (line.closed) {
    const ahead = (p: RoutePoint) => (p.alongM - minAlongM! + line.lengthM) % line.lengthM >= MIN_RIDE_M;
    const points = purpose === "off" && minAlongM !== undefined ? meant.filter(ahead) : meant;
    return { points, refused: points.length ? null : "before_pickup" };
  }
  const first = line.stops[0]!.alongM;
  const last = line.stops.at(-1)!.alongM;
  const within = meant.map((p) =>
    p.alongM < first ? pointAlong(line, first, from) : purpose === "off" && p.alongM > last ? pointAlong(line, last, from) : p,
  );
  const points =
    purpose === "on"
      ? within.filter((p) => p.alongM <= last - MIN_RIDE_M)
      : within.filter((p) => p.alongM >= (minAlongM ?? first) + MIN_RIDE_M);
  return { points, refused: points.length ? null : purpose === "on" ? "past_end" : "before_pickup" };
}

/** Numbers only when both stops have pins: a stop without one may be somewhere else. */
function onRouteText(line: RouteLine, { afterStop, alongM }: RoutePoint): string {
  const count = line.stops.length;
  if (!line.closed && alongM >= line.stops[count - 1]!.alongM) {
    return line.stops[count - 1]!.pinned ? "On the route, at the last stop" : "On the route";
  }
  const next = (afterStop + 1) % count;
  return line.stops[afterStop]!.pinned && line.stops[next]!.pinned
    ? `On the route, between stops ${afterStop + 1} and ${next + 1}`
    : "On the route";
}

/** "between Payanan Road and Luna NHS", with the nearest stops that have pins. */
export function spotLabel(line: RouteLine, names: readonly string[], afterStop: number): string {
  const count = line.stops.length;
  const named = (from: number, step: 1 | -1): string | undefined => {
    for (let n = 0; n < count; n++) {
      const i = from + n * step;
      if (!line.closed && (i < 0 || i >= count)) return undefined;
      const at = ((i % count) + count) % count;
      if (line.stops[at]!.pinned && names[at]) return names[at];
    }
    return undefined;
  };
  const before = named(afterStop, -1);
  const after = named(afterStop + 1, 1);
  if (before && after) return `between ${before} and ${after}`;
  if (after) return `before ${after}`;
  return before ? `after ${before}` : "on the route";
}

/**
 * A stop's label says where the e-trike goes after it, so the label of the
 * stop before the spot counts. The next stop may be the end where it turns.
 */
function wayLabels(input: PickerInput, points: RoutePoint[]): string[] {
  const labels = points.map((p) => input.directionLabels?.[p.afterStop]?.trim());
  if (labels.every(Boolean) && new Set(labels).size === labels.length) {
    return labels.map((label) => label![0]!.toUpperCase() + label!.slice(1));
  }
  return points.map((p) => {
    const next = (p.afterStop + 1) % input.line.stops.length;
    return `Towards ${input.stopNames?.[next] ?? `stop ${next + 1}`}`;
  });
}

export function pickerView(input: PickerInput): PickerView {
  const { service, purpose, line, place } = input;
  const view: PickerView = {
    heading: HEADING[purpose],
    text: TAP[purpose],
    choice: null,
    question: null,
    ways: [],
    notice: null,
    button: null,
    point: null,
  };
  if (!place) return input.finding ? { ...view, text: "Finding your location… You can also tap the map." } : view;

  const own = place.source === "gps";
  const nearestM = snapToRoute(line, place)[0]!.distanceM;
  if (own && classifyPoint(nearestM) === "far") {
    return {
      ...view,
      heading: `You are ${walkText(nearestM)} from this route`,
      text: "Tap a spot on the route, or choose a stop.",
    };
  }

  const { points, refused } = offeredPoints(input, place);
  if (refused) return { ...view, text: REFUSED[refused] };

  // Where an e-jeep's road passes twice, the server takes the first time.
  let point = service === "ejeep" ? points.reduce((a, b) => (b.alongM < a.alongM ? b : a)) : points[0]!;
  if (service === "etrike") {
    const picked = pickRoutePoint(points);
    // Passes between the same two stops go the same way.
    const ways = (picked.kind === "ask" ? picked.points : []).filter(
      (p, i, all) => all.findIndex((other) => other.afterStop === p.afterStop) === i,
    );
    if (ways.length > 1) {
      const labels = wayLabels(input, ways);
      view.question = "Which way are you going?";
      view.ways = ways.map((p, i) => ({ label: labels[i]!, afterStop: p.afterStop }));
      const chosen = ways.find((p) => p.afterStop === input.way);
      if (!chosen) return { ...view, text: null };
      point = chosen;
    }
  }

  const exact = !own || (place.accuracyM !== null && place.accuracyM <= APPROXIMATE_ACCURACY_M);
  view.notice = exact ? null : "Your location is not exact. Check the dot, or tap the right spot.";
  view.point = point;
  if (classifyPoint(point.distanceM) === "on_route") {
    const title = purpose === "on" ? "Pick me up here" : "Drop me off here";
    const button = purpose === "on" && service === "ejeep" ? "Next: where to get off" : title;
    return { ...view, text: null, choice: { title, detail: onRouteText(line, point) }, button };
  }
  const missed = `The ${RIDE[service]} doesn't pass ${own ? "where you are" : "there"}.`;
  return purpose === "on"
    ? {
        ...view,
        heading: `Walk ${walkText(point.distanceM)} to the route`,
        text: `${missed} Wait at the green dot and it will pick you up there.`,
        button: "Pick me up at the green dot",
      }
    : {
        ...view,
        heading: `Walk ${walkText(point.distanceM)} from the route`,
        text: `${missed} Get off at the dark square and walk from there.`,
        button: "Drop me off at the dark square",
      };
}
