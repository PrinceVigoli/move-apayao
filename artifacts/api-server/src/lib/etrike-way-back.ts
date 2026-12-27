import type { EtrikeStopPoint } from "./etrike";
import { decodeLine, HOP_RADIUS_M, nearestOn, partOf, passesOf, SAME_PASS_M, type LinePoint, type RoadPath, type StopLine } from "./road-line";
import { haversineMeters } from "./trail-distance";

/**
 * On a road that is used both ways an e-trike comes by the stops of the way back before it has turned. Near such a stop
 * is then not at that stop: these pure rules tell where that is so, and when the e-trike is on the way back.
 */

export const ETRIKE_STOP_RADIUS_M = 60;
export const ETRIKE_TWIN_STOP_RADIUS_M = 100;
/** Going back this far from the nearest they came to the next stop is the way back; less can be a weak signal while they stand. */
const TURNED_M = 100;
/** Two stops this close: the first counts 60 m before it, and the e-trike may still be beside the second then. */
const CLOSE_STOPS_M = 120;
/** Past the next stop: more than any way to it. Not Infinity, because the notes are stored as JSON. */
const PAST_NEXT_M = 1_000_000;
/** Positions this close along the road are one place where they stand. */
const SAME_PLACE_M = 15;

/** What is known since the last stop, for the way to the next one. */
export type WayBackNotes = {
  /**
   * Metres still to go at the newest position: the least and the most, where the road comes by it more than once.
   * `past`: it is farther back than every stop of the way back that they come by before the next one.
   */
  leftM?: { least: number; most: number; past?: true };
  /** The fewest metres to go that two positions in a row both reached. */
  nearestM?: number;
  /** They went back, or past the next stop: they are on the way back. */
  turned?: true;
  /** They are past those stops: they turned and nobody saw it in time, or they went back behind the last stop and will come again. */
  pastThem?: true;
  /** They were nearer to the last stop than to the next. */
  atLast?: true;
  /** Their newest position was more than 100 m from the last stop, on the side of the next. */
  away?: true;
};

/**
 * A stop of the way back counted, but nobody saw them at the turning stop. Perhaps they only went back for someone, to the
 * stop before it or behind that one, and drive on. Or they started where the road is used both ways, and this is the other
 * way than that of the stop that counted. This is what is known then for the way to the next stop on it.
 */
export type OpenWay = {
  /** The stop where this way begins, and when they were last there. */
  lastStopId: number;
  lastStopAtMs: number;
  /**
   * Metres still to go at the newest position that tells; missing while they are behind its start. `shared`: the way back
   * takes the road there too, so nothing tells the two apart.
   */
  leftM?: { least: number; most: number; shared?: true };
  /** The most metres to go since they came on it: those of the first position, and later what two in a row both had. */
  farthestM?: number;
  /** Where they had the most metres to go and were not Full, and when they were last there. `over`: they were Full after that. */
  farthest?: LinePoint & { atMs: number; leftM: number; over?: true };
  /** They were Full at some time since they were last at its start and not Full. */
  wasFull?: true;
  /** They started their duty beside this way, with at most so many metres to go. */
  fromM?: number;
};

/** The legs around a driver's last stop: `stop(0)` is the last stop, `road(0)` the saved road from it to `stop(1)`, the next. */
export type EtrikeLeg = { stop: (k: number) => EtrikeStopPoint; road: (k: number) => RoadPath | null; stopCount: number };

const within = (a: LinePoint, b: LinePoint, radiusM: number) => haversineMeters(a, b) <= radiusM;
const isNearerTo = (a: LinePoint, b: LinePoint, position: LinePoint) => haversineMeters(position, a) < haversineMeters(position, b);

/** The road from each stop to the one after it, cut out once for each line. */
const legRoads = new WeakMap<StopLine, (RoadPath | null)[]>();
function roadsOf(line: StopLine): (RoadPath | null)[] {
  let roads = legRoads.get(line);
  if (!roads) {
    const path = decodeLine(line.polyline)!;
    roads = line.stopMeasuresM.slice(1).map((toM, i) => partOf(path, line.stopMeasuresM[i], toM));
    legRoads.set(line, roads);
  }
  return roads;
}

export function legAt(stops: EtrikeStopPoint[], line: StopLine | null, lastStopId: number): EtrikeLeg {
  const roads = line && roadsOf(line);
  const at = (k: number) => (stops.findIndex((s) => s.id === lastStopId) + k + stops.length) % stops.length;
  return { stop: (k) => stops[at(k)], road: (k) => roads?.[at(k)] ?? null, stopCount: stops.length };
}

/** Whether an e-trike comes by a stop on the way between two others. In the last 60 m it has reached the second one first. */
function comesBy(stop: LinePoint, from: LinePoint, to: LinePoint, road: RoadPath | null): boolean {
  if (within(stop, from, ETRIKE_TWIN_STOP_RADIUS_M)) return true;
  if (!road) return haversineMeters(from, stop) + haversineMeters(stop, to) <= haversineMeters(from, to) + ETRIKE_STOP_RADIUS_M;
  const before = partOf(road, 0, road.lengthM - ETRIKE_STOP_RADIUS_M);
  return before !== null && nearestOn(before, stop).distanceM <= HOP_RADIUS_M;
}

/** How many of the stops after the next one they come by before it: from `stop(2)` on, these count only on the way back. */
export function stopsOnWayBack(leg: EtrikeLeg): number {
  let count = 0;
  while (count + 2 < leg.stopCount && comesBy(leg.stop(count + 2), leg.stop(0), leg.stop(1), leg.road(0))) count++;
  return count;
}

/** The next stop is close to the last one, and they came by it on the way there. */
const isNextBehind = (leg: EtrikeLeg): boolean =>
  leg.stopCount > 2 && within(leg.stop(1), leg.stop(0), CLOSE_STOPS_M) && comesBy(leg.stop(1), leg.stop(-1), leg.stop(0), leg.road(-1));

/** On the way back from the last stop, on the next one's side. */
const isAway = (leg: EtrikeLeg, position: LinePoint): boolean =>
  isNearerTo(leg.stop(1), leg.stop(0), position) && !within(position, leg.stop(0), ETRIKE_TWIN_STOP_RADIUS_M);

/**
 * Whether a position reaches the next stop: within 60 m of it. One behind the last stop, which counted 60 m before it,
 * must wait until they have been there. It counts also when they are past it: that near, it is easily missed.
 */
export function reachesNext(before: WayBackNotes | undefined, leg: EtrikeLeg, position: LinePoint): boolean {
  const isNear = within(position, leg.stop(1), ETRIKE_STOP_RADIUS_M);
  if (!isNextBehind(leg)) return isNear;
  return isNear ? isAway(leg, position) || (before?.atLast === true && isNearerTo(leg.stop(1), leg.stop(0), position))
    : before?.away === true && isAway(leg, position);
}

/**
 * The stops they can be on the way to: a point before one of these is served when they are there. On the way back also
 * the stop after those they come by twice, because they may have passed the last of them unseen.
 */
export function nextStopIds(notes: WayBackNotes | undefined, leg: EtrikeLeg): number[] {
  const after = stopsOnWayBack(leg) + 2;
  const steps = [1];
  if (notes?.turned) for (let k = 2; k < after; k++) steps.push(k);
  if ((notes?.turned || notes?.pastThem) && after < leg.stopCount) steps.push(after);
  return steps.map((k) => leg.stop(k).id);
}

/** Metres still to go to the next stop; null where the position does not tell, as in a side street. */
function metresLeft(leg: EtrikeLeg, behind: number, position: LinePoint): WayBackNotes["leftM"] | null {
  const road = leg.road(0);
  let left: number[];
  let past = false;
  if (road) {
    left = passesOf(road, position).map(({ measureM }) => road.lengthM - measureM);
    if (left.length > 0) {
      // The last stop counts 60 m before it: there, too, they have the whole way to go.
      if (within(position, leg.stop(0), ETRIKE_STOP_RADIUS_M)) left.push(road.lengthM);
    } else {
      // Beside which road after the next stop they are; of two as near, the first.
      const besideM = Array.from({ length: behind + 2 }, (_, i) => leg.road(i + 1)).map((r) => (r ? nearestOn(r, position).distanceM : Infinity));
      const nearest = Math.min(...besideM);
      if (nearest > HOP_RADIUS_M) return null;
      left = [PAST_NEXT_M];
      past = besideM.indexOf(nearest) >= behind;
    }
  } else {
    left = [haversineMeters(position, leg.stop(1))];
    past = left[0]! > haversineMeters(leg.stop(behind > 0 ? behind + 1 : 0), leg.stop(1)) + ETRIKE_STOP_RADIUS_M;
  }
  return { least: Math.round(Math.min(...left)), most: Math.round(Math.max(...left)), ...(past && { past: true as const }) };
}

/** Two positions in a row must say the same: one alone can be a jump of the signal. */
function noteMetresLeft(notes: WayBackNotes, leg: EtrikeLeg, behind: number, position: LinePoint): WayBackNotes {
  const leftM = notes.turned ? null : metresLeft(leg, behind, position);
  if (!leftM) return notes;
  if (!notes.leftM) return { ...notes, leftM };
  // They were within 60 m of the last stop, so they never had more to go than this.
  const atMostM = (leg.road(0)?.lengthM ?? haversineMeters(leg.stop(0), leg.stop(1))) + ETRIKE_STOP_RADIUS_M;
  const nearestM = Math.round(Math.min(notes.nearestM ?? atMostM, Math.max(notes.leftM.most, leftM.most)));
  if (Math.min(notes.leftM.least, leftM.least) < nearestM + TURNED_M) return { ...notes, leftM, nearestM };
  // Whether they turned or only went back for something does not show here: the next stop may still come.
  if (notes.leftM.past || leftM.past) return { ...notes, leftM, nearestM, pastThem: true };
  const { leftM: _left, nearestM: _nearest, pastThem: _past, ...rest } = notes;
  return { ...rest, turned: true };
}

/** How far a position is from the road that they take when they turned: `back` is the leg after the stop that counted. */
function besideRoadBack(way: EtrikeLeg, back: EtrikeLeg, position: LinePoint): number {
  // Not the way itself, which comes again after few stops.
  const roads = [0, 1].filter((i) => back.stop(i).id !== way.stop(0).id).map((i) => back.road(i));
  return Math.min(...roads.map((r) => (r ? nearestOn(r, position).distanceM : Infinity)));
}

/**
 * Metres still to go to the turning stop, or behind the start of the way to it; null where the position does not tell.
 * `fromM`: they started beside this way, see OpenWay.
 */
function placeOnWay(way: EtrikeLeg, back: EtrikeLeg, position: LinePoint, fromM?: number): OpenWay["leftM"] | "behind" | null {
  const road = way.road(0);
  const besideBackM = besideRoadBack(way, back, position);
  const nearerM = road ? besideBackM - nearestOn(road, position).distanceM : Infinity;
  // Who started beside this way may still be coming to its first stop: that is up to 100 m from the stop that counted, and a
  // stop counts from 60 m before it.
  const mayBeComing = fromM !== undefined && within(position, way.stop(0), ETRIKE_STOP_RADIUS_M + ETRIKE_TWIN_STOP_RADIUS_M);
  if (nearerM < -SAME_PASS_M) {
    const before = mayBeComing ? way.road(-1) : null;
    const isComing = before !== null && nearestOn(before, position).distanceM <= besideBackM + SAME_PASS_M;
    return isComing ? { least: Math.round(road!.lengthM), most: Math.round(road!.lengthM), shared: true } : "behind";
  }
  const left = metresLeft(way, stopsOnWayBack(way), position);
  if (left?.past) {
    if (fromM === undefined) return "behind";
    // Who started beside this way and is past its end was on it.
    if (road) return { least: 0, most: 0 };
    const wholeM = Math.round(haversineMeters(way.stop(0), way.stop(1)));
    return mayBeComing ? { least: wholeM, most: wholeM, shared: true } : "behind";
  }
  if (!left || left.least === PAST_NEXT_M) return null;
  return fromM !== undefined && left.least > fromM + TURNED_M ? "behind" : { ...left, ...(nearerM <= SAME_PASS_M && { shared: true as const }) };
}

/**
 * Without a road line, at a sharp bend or fork: from the stop across the road the way home comes nearer to the turning stop,
 * too. Whoever started there and comes nearer may be on either way.
 */
function homeComesNearer(way: EtrikeLeg): boolean {
  if (way.road(0)) return false;
  const across = Array.from({ length: stopsOnWayBack(way) }, (_, i) => i + 2)
    .find((k) => within(way.stop(k), way.stop(0), ETRIKE_TWIN_STOP_RADIUS_M));
  return across !== undefined
    && haversineMeters(way.stop(across + 1), way.stop(1)) <= haversineMeters(way.stop(across), way.stop(1));
}

/**
 * The notes for a way that they may still be on, after one more position, newer than all before it. `isOn`: they are on it.
 * On that way two positions in a row are 100 m nearer to the turning stop than the farthest, or one is at that stop; both only
 * where the way back does not come by, and never the first position on it.
 */
export function noteOpenWay(open: OpenWay, way: EtrikeLeg, back: EtrikeLeg, position: LinePoint, atMs: number,
  isFull: boolean): { open: OpenWay; isOn: boolean } {
  const isAtStart = within(position, way.stop(0), ETRIKE_STOP_RADIUS_M);
  const wasFull = isFull || (open.wasFull && !isAtStart);
  const start: OpenWay = { lastStopId: open.lastStopId, lastStopAtMs: isAtStart ? atMs : open.lastStopAtMs, ...(wasFull && { wasFull: true as const }),
    ...(open.fromM !== undefined && { fromM: open.fromM }) };
  const leftM = placeOnWay(way, back, position, open.fromM);
  if (leftM === "behind") return { open: start, isOn: false };
  const { leftM: before, farthestM, farthest } = open;
  if (!leftM) return { open: { ...start, ...(before && { leftM: before }), ...(farthestM !== undefined && { farthestM }), ...(farthest && { farthest }) }, isOn: false };
  const isFarthest = !farthest || farthest.over || leftM.least >= farthest.leftM - SAME_PLACE_M;
  const place = isFull ? farthest && { ...farthest, over: true as const }
    : isFarthest ? { lat: position.lat, lon: position.lon, atMs, leftM: Math.max(leftM.least, farthest && !farthest.over ? farthest.leftM : 0) } : farthest;
  const notes = { ...start, leftM, ...(place && { farthest: place }) };
  if (!before || farthestM === undefined) return { open: { ...notes, farthestM: leftM.least }, isOn: false };
  // One position at the turning stop says enough only where a stop of the way back lies beside the way there.
  const isAtEnd = !leftM.shared && stopsOnWayBack(way) > 0
    && within(position, way.stop(1), ETRIKE_STOP_RADIUS_M) && !within(position, back.stop(0), ETRIKE_STOP_RADIUS_M);
  // Where the next stop is the one at which this way begins, whoever goes back for someone goes towards its end, too.
  const isNearer = !leftM.shared && !before.shared && back.stop(1).id !== way.stop(0).id
    && !(open.fromM !== undefined && homeComesNearer(way))
    && Math.max(before.most, leftM.most) <= farthestM - TURNED_M;
  return { open: { ...notes, farthestM: Math.max(farthestM, Math.min(before.least, leftM.least)) }, isOn: isAtEnd || isNearer };
}

/**
 * Whether they may still come back to this way after a stop: one that they come by twice on it, or the one after those
 * where that lies beside the road to the way's start.
 */
export function isBackFrom(way: EtrikeLeg, stopId: number): boolean {
  if (stepsTo(way, stopId) !== null) return true;
  const k = stopsOnWayBack(way) + 2;
  return k < way.stopCount && way.stop(k).id === stopId && comesBy(way.stop(k), way.stop(-1), way.stop(0), way.road(-1));
}

/** How many stops on from the last one this is, when it is one that they come by twice on this way; else null. */
function stepsTo(way: EtrikeLeg, stopId: number): number | null {
  for (let k = stopsOnWayBack(way) + 1; k > 1; k--) if (way.stop(k).id === stopId) return k;
  return null;
}

/**
 * A driver starts beside a stop where the road is used both ways: the last stop before this place for the other way, or the
 * next one when that is less than 100 m ahead: the two of a place are seldom exactly opposite. Null where the road is used
 * one way, and where that stop is the one before or after this one, as beside the turning stop.
 */
export function otherWay(stops: EtrikeStopPoint[], line: StopLine | null, stop: EtrikeStopPoint, position: LinePoint): EtrikeStopPoint | null {
  const at = (i: number) => stops[(i + stops.length) % stops.length];
  const after = (s: EtrikeStopPoint) => at(stops.indexOf(s) + 1);
  const others = line
    ? passesOf(decodeLine(line.polyline)!, position)
        .flatMap(({ measureM }) => [ETRIKE_TWIN_STOP_RADIUS_M, ETRIKE_STOP_RADIUS_M].map((aheadM) =>
          at(line.stopMeasuresM.filter((m) => m <= measureM + aheadM).length - 1)))
    // Without a road: a stop near this one, when the two ways lead apart, or when the way from there comes back by this one: at a
    // sharp bend both ways lead to the same side.
    : stops.filter((s) => within(s, stop, ETRIKE_TWIN_STOP_RADIUS_M)
        && (haversineMeters(after(stop), after(s)) > haversineMeters(stop, after(s)) || stepsTo(legAt(stops, null, s.id), stop.id) !== null));
  return others.find((s) => s.id !== stop.id && s.id !== after(stop).id && after(s).id !== stop.id) ?? null;
}

/** The first notes for the way from the last stop to the next, when `leg.stop(k)` behind them counts at this position. */
export function openWay(leg: EtrikeLeg, k: number, since: Pick<OpenWay, "lastStopAtMs" | "wasFull" | "fromM">, position: LinePoint, atMs: number,
  isFull: boolean): OpenWay {
  const back: EtrikeLeg = { ...leg, stop: (i) => leg.stop(k + i), road: (i) => leg.road(k + i) };
  return noteOpenWay({ lastStopId: leg.stop(0).id, ...since }, leg, back, position, atMs, isFull).open;
}

/** The first notes for the way from `other` of a driver who starts beside a stop, or who started at `other` and seems to go this stop's way. */
export function startedBeside(stops: EtrikeStopPoint[], line: StopLine | null, other: EtrikeStopPoint, stop: EtrikeStopPoint, position: LinePoint,
  atMs: number, isFull: boolean): OpenWay {
  const k = (stops.indexOf(stop) - stops.indexOf(other) + stops.length) % stops.length;
  // As if they were Full until here: they did not come by those who wait between that stop and this place.
  const open = openWay(legAt(stops, line, other.id), k, { lastStopAtMs: atMs, wasFull: true, fromM: PAST_NEXT_M }, position, atMs, isFull);
  return { ...open, ...(open.leftM && { fromM: open.leftM.most }) };
}

/** The notes after one more position, newer than all before it; undefined where this leg needs none. */
export function noteWayBack(before: WayBackNotes | undefined, leg: EtrikeLeg, position: LinePoint): WayBackNotes | undefined {
  let notes = before ?? {};
  const behind = stopsOnWayBack(leg);
  if (behind > 0) notes = noteMetresLeft(notes, leg, behind, position);
  if (isNextBehind(leg)) {
    const { away: _away, ...rest } = notes;
    notes = isNearerTo(leg.stop(0), leg.stop(1), position) ? { ...rest, atLast: true } : isAway(leg, position) ? { ...rest, away: true } : rest;
  }
  return Object.keys(notes).length > 0 ? notes : undefined;
}
