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
 * stop before it or behind that one, and drive on: this is what is known then for the way to the turning stop.
 */
export type OpenWay = {
  /** The stop where this way begins, and when they were last there or behind it. */
  lastStopId: number;
  lastStopAtMs: number;
  /** Metres still to go at the newest position; missing while they are behind its start. */
  leftM?: { least: number; most: number };
  /** The most metres to go that two positions in a row both had since they came on it. */
  farthestM?: number;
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
    past = left[0]! > haversineMeters(leg.stop(behind + 1), leg.stop(1)) + ETRIKE_STOP_RADIUS_M;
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

/** Whether they are on the road that they take when they turned, and not on the way: `back` is the leg after the stop that counted. */
function isOnRoadBack(way: EtrikeLeg, back: EtrikeLeg, position: LinePoint): boolean {
  const road = way.road(0);
  if (!road) return false;
  const besideM = nearestOn(road, position).distanceM - SAME_PASS_M;
  return [back.road(0), back.road(1)].some((r) => r !== null && nearestOn(r, position).distanceM < besideM);
}

/** Metres still to go to the turning stop, or behind the start of the way to it; null where the position does not tell. */
function placeOnWay(way: EtrikeLeg, back: EtrikeLeg, position: LinePoint): { least: number; most: number } | "behind" | null {
  if (isOnRoadBack(way, back, position)) return "behind";
  const left = metresLeft(way, stopsOnWayBack(way), position);
  if (left?.past) return "behind";
  return !left || left.least === PAST_NEXT_M ? null : left;
}

/**
 * The notes for a way that they may still be on, after one more position, newer than all before it. `isOn`: they are on it.
 * On that way two positions in a row are 100 m nearer to the turning stop than the farthest, or one is at that stop.
 */
export function noteOpenWay(open: OpenWay, way: EtrikeLeg, back: EtrikeLeg, position: LinePoint, atMs: number): { open: OpenWay; isOn: boolean } {
  const leftM = placeOnWay(way, back, position);
  const isAtStart = leftM === "behind" || within(position, way.stop(0), ETRIKE_STOP_RADIUS_M);
  const notes = { ...open, ...(isAtStart && { lastStopAtMs: atMs }) };
  if (leftM === "behind") return { open: { lastStopId: notes.lastStopId, lastStopAtMs: notes.lastStopAtMs }, isOn: false };
  if (!leftM) return { open: notes, isOn: false };
  const { leftM: before, farthestM } = open;
  if (!before || farthestM === undefined) return { open: { ...notes, leftM, farthestM: leftM.least }, isOn: false };
  const isAtEnd = within(position, way.stop(1), ETRIKE_STOP_RADIUS_M) && !within(position, back.stop(0), ETRIKE_STOP_RADIUS_M);
  const isNearer = Math.max(before.most, leftM.most) <= farthestM - TURNED_M;
  return { open: { ...notes, leftM, farthestM: Math.max(farthestM, Math.min(before.least, leftM.least)) }, isOn: isAtEnd || isNearer };
}

/**
 * Whether they may still come back to this way after a stop: one that they come by twice on it, or the one after those
 * where that lies close behind the way's start, beside the road to it.
 */
export function isBackFrom(way: EtrikeLeg, stopId: number): boolean {
  const twice = stopsOnWayBack(way);
  const after = way.stop(twice + 2);
  if (after.id === stopId) return twice + 2 < way.stopCount && comesBy(after, way.stop(-1), way.stop(0), way.road(-1));
  return Array.from({ length: twice }, (_, i) => way.stop(i + 2).id).includes(stopId);
}

/** The first notes for the way from the last stop to the next, when `leg.stop(k)` behind them counts at this position. */
export function openWay(leg: EtrikeLeg, k: number, lastStopAtMs: number, position: LinePoint, atMs: number): OpenWay {
  const back: EtrikeLeg = { ...leg, stop: (i) => leg.stop(k + i), road: (i) => leg.road(k + i) };
  return noteOpenWay({ lastStopId: leg.stop(0).id, lastStopAtMs }, leg, back, position, atMs).open;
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
