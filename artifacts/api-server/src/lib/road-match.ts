import { logger } from "./logger";
import {
  MAX_GAP_MS,
  computeTrailDistance,
  haversineMeters,
  keptTrailPoints,
  type DistanceSource,
  type TrailPoint,
} from "./trail-distance";

/**
 * Road-snapped travelled distance (Part 24). The kept GPS points of a trip or
 * run go to the self-hosted OSRM `/match` service (infra/osrm). When OSRM is
 * not configured, unreachable, slower than the timeout, or not confident
 * enough, the result is exactly `computeTrailDistance` (gps / gps_partial /
 * no_gps). This never decides a fare: `distance_km` stays the quoted route.
 */
export type TravelledSource = DistanceSource | "osrm_match" | "osrm_partial";

export interface RoadMatch {
  distanceKm: number | null;
  source: TravelledSource;
  /** Confidence-weighted share of the sent points OSRM matched (0–1); null on fallback. */
  confidence: number | null;
  /** The matched road geometry, polyline6; null on fallback. */
  matchedPolyline: string | null;
  keptPoints: number;
}

export interface MatchOptions {
  /** OSRM origin, e.g. http://osrm:5000. Defaults to OSRM_URL; empty means not configured. */
  osrmUrl?: string | null;
  fetch?: typeof fetch;
  /** Per request; a slower answer falls back. */
  timeoutMs?: number;
  /** For the whole trail; once spent, the trail falls back to GPS. */
  budgetMs?: number;
}

/**
 * Points per /match request. osrm-routed allows up to 500 (--max-matching-size),
 * but 100 keeps each GET URL near 4 KB, well under common URL limits.
 */
export const MAX_MATCH_POINTS = 100;
export const OSRM_TIMEOUT_MS = 5_000;
/** All chunks of one trail together. */
export const OSRM_TRAIL_BUDGET_MS = 12_000;
/** Below this confidence-weighted coverage the GPS method is trusted instead. */
export const MIN_MATCH_COVERAGE = 0.6;
const MIN_RADIUS_M = 5;
const MAX_RADIUS_M = 50;

export function travelledSource(gpsSource: "gps" | "gps_partial", unbridgedGap: boolean): TravelledSource {
  return gpsSource === "gps_partial" || unbridgedGap ? "osrm_partial" : "osrm_match";
}

const radiusFor = (accuracyM: number | null) =>
  accuracyM === null ? MAX_RADIUS_M : Math.round(Math.min(MAX_RADIUS_M, Math.max(MIN_RADIUS_M, accuracyM)));

export function buildMatchUrl(baseUrl: string, points: TrailPoint[]): string {
  const coords = points.map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(";");
  const timestamps = points.map((p) => Math.floor(p.capturedAt.getTime() / 1000)).join(";");
  const radiuses = points.map((p) => radiusFor(p.accuracyM)).join(";");
  // Raw semicolons, as in the OSRM docs; nothing here needs URL escaping.
  return (
    `${baseUrl.replace(/\/+$/, "")}/match/v1/driving/${coords}` +
    `?timestamps=${timestamps}&radiuses=${radiuses}` +
    `&gaps=split&tidy=true&overview=full&geometries=polyline6&annotations=distance`
  );
}

export interface TrailChunk {
  /** Index of `points[0]` in the whole trail. */
  offset: number;
  points: TrailPoint[];
}

/** Chunks of at most MAX_MATCH_POINTS points; each chunk starts on the previous chunk's last point. */
export function chunkTrail(points: TrailPoint[], size = MAX_MATCH_POINTS): TrailChunk[] {
  const chunks: TrailChunk[] = [];
  let offset = 0;
  while (offset < points.length - 1 || chunks.length === 0) {
    chunks.push({ offset, points: points.slice(offset, offset + size) });
    if (offset + size >= points.length) break;
    offset += size - 1;
  }
  return chunks;
}

// ── OSRM response ───────────────────────────────────────────────────────────

interface Matching {
  confidence: number;
  distance: number;
  geometry: string;
}

interface Tracepoint {
  matchingsIndex: number;
  location: [number, number];
}

interface ParsedMatch {
  matchings: Matching[];
  tracepoints: (Tracepoint | null)[];
}

class OsrmError extends Error {}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** `NoMatch` is an empty match; any other non-Ok code or a malformed body is an error. */
function parseMatch(body: unknown, sent: number): ParsedMatch {
  if (typeof body !== "object" || body === null) throw new OsrmError("not an object");
  const { code, matchings, tracepoints } = body as Record<string, unknown>;
  if (code === "NoMatch") return { matchings: [], tracepoints: Array(sent).fill(null) };
  if (code !== "Ok") throw new OsrmError(`code ${String(code)}`);
  if (!Array.isArray(matchings) || !Array.isArray(tracepoints) || tracepoints.length !== sent) {
    throw new OsrmError("unexpected shape");
  }
  const parsedMatchings = matchings.map((m: unknown) => {
    const { confidence, distance, geometry } = (m ?? {}) as Record<string, unknown>;
    if (!isNum(confidence) || !isNum(distance) || distance < 0 || typeof geometry !== "string") {
      throw new OsrmError("bad matching");
    }
    return { confidence: Math.min(1, Math.max(0, confidence)), distance, geometry };
  });
  const parsedTracepoints = tracepoints.map((t: unknown): Tracepoint | null => {
    if (t === null) return null;
    const { matchings_index: mi, location } = (t ?? {}) as Record<string, unknown>;
    if (
      !Number.isInteger(mi) ||
      (mi as number) < 0 ||
      (mi as number) >= parsedMatchings.length ||
      !Array.isArray(location) ||
      !isNum(location[0]) ||
      !isNum(location[1])
    ) {
      throw new OsrmError("bad tracepoint");
    }
    return { matchingsIndex: mi as number, location: [location[0], location[1]] };
  });
  return { matchings: parsedMatchings, tracepoints: parsedTracepoints };
}

async function requestMatch(url: string, sent: number, fetchImpl: typeof fetch, timeoutMs: number) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new OsrmError(`HTTP ${response.status}, body is not JSON`);
  }
  // OSRM answers NoMatch with HTTP 400; parseMatch tells it apart from real errors.
  if (!response.ok && (body as { code?: unknown } | null)?.code !== "NoMatch") {
    throw new OsrmError(`HTTP ${response.status}`);
  }
  return parseMatch(body, sent);
}

// ── Summing ─────────────────────────────────────────────────────────────────

interface Segment {
  first: number;
  last: number;
  startLoc: [number, number];
  endLoc: [number, number];
  distance: number;
  confidence: number;
  geometry: string;
}

interface MatchSummary {
  meters: number;
  coverage: number;
  unbridgedGap: boolean;
  polyline: string | null;
}

/**
 * Sums the matchings of every chunk in trail order. Consecutive matchings are
 * joined by a straight line only when the silence between them is < 3 min;
 * otherwise that stretch is left out and the result is partial. A point OSRM
 * tidied away (null tracepoint) inside one matching counts as covered by it.
 */
function summarize(points: TrailPoint[], chunks: { offset: number; match: ParsedMatch }[]): MatchSummary {
  const coverage = new Array<number>(points.length).fill(0);
  const segments: Segment[] = [];
  for (const { offset, match } of chunks) {
    const bySegment = new Map<number, { first: number; last: number; startLoc: [number, number]; endLoc: [number, number] }>();
    match.tracepoints.forEach((tp, i) => {
      if (!tp) return;
      const g = offset + i;
      const seg = bySegment.get(tp.matchingsIndex);
      if (!seg) bySegment.set(tp.matchingsIndex, { first: g, last: g, startLoc: tp.location, endLoc: tp.location });
      else {
        seg.last = g;
        seg.endLoc = tp.location;
      }
    });
    for (const [index, seg] of bySegment) {
      const m = match.matchings[index]!;
      for (let g = seg.first; g <= seg.last; g++) coverage[g] = Math.max(coverage[g]!, m.confidence);
      segments.push({ ...seg, distance: m.distance, confidence: m.confidence, geometry: m.geometry });
    }
  }
  segments.sort((a, b) => a.first - b.first || a.last - b.last);

  const time = (g: number) => points[g]!.capturedAt.getTime();
  let meters = 0;
  let unbridgedGap = false;
  const vertices: [number, number][] = [];
  segments.forEach((seg, i) => {
    meters += seg.distance;
    const prev = segments[i - 1];
    if (prev) {
      if (time(seg.first) - time(prev.last) < MAX_GAP_MS) {
        meters += haversineMeters(
          { lon: prev.endLoc[0], lat: prev.endLoc[1] },
          { lon: seg.startLoc[0], lat: seg.startLoc[1] },
        );
      } else {
        unbridgedGap = true;
      }
    }
    for (const v of decodePolyline(seg.geometry)) {
      const lastV = vertices[vertices.length - 1];
      if (!lastV || lastV[0] !== v[0] || lastV[1] !== v[1]) vertices.push(v);
    }
  });
  if (segments.length > 0) {
    // Unmatched points at either end: a long stretch there is missing distance.
    if (time(segments[0]!.first) - time(0) >= MAX_GAP_MS) unbridgedGap = true;
    if (time(points.length - 1) - time(segments[segments.length - 1]!.last) >= MAX_GAP_MS) unbridgedGap = true;
  }
  return {
    meters,
    coverage: points.length ? coverage.reduce((a, b) => a + b, 0) / points.length : 0,
    unbridgedGap,
    polyline: vertices.length ? encodePolyline(vertices) : null,
  };
}

/** One point per whole second: OSRM needs strictly increasing timestamps. */
function onePerSecond(points: TrailPoint[]): TrailPoint[] {
  const out: TrailPoint[] = [];
  let lastSecond = -Infinity;
  for (const p of points) {
    const s = Math.floor(p.capturedAt.getTime() / 1000);
    if (s > lastSecond) {
      out.push(p);
      lastSecond = s;
    }
  }
  return out;
}

/**
 * Travelled distance for a trail inside [windowStart, windowEnd]: road-matched
 * when OSRM is configured and confident, otherwise `computeTrailDistance`.
 * Never throws.
 */
export async function matchTrail(
  points: TrailPoint[],
  windowStart: Date,
  windowEnd: Date,
  options: MatchOptions = {},
): Promise<RoadMatch> {
  const gps = computeTrailDistance(points, windowStart, windowEnd);
  const fallback: RoadMatch = { ...gps, confidence: null, matchedPolyline: null };
  const baseUrl = (options.osrmUrl === undefined ? process.env.OSRM_URL : options.osrmUrl)?.trim();
  if (!baseUrl || gps.source === "no_gps") return fallback;

  try {
    const kept = onePerSecond(keptTrailPoints(points, windowStart, windowEnd));
    const fetchImpl = options.fetch ?? fetch;
    const timeoutMs = options.timeoutMs ?? OSRM_TIMEOUT_MS;
    const deadline = Date.now() + (options.budgetMs ?? OSRM_TRAIL_BUDGET_MS);
    const answers: { offset: number; match: ParsedMatch }[] = [];
    for (const chunk of chunkTrail(kept)) {
      // A partly matched trail is never mixed with GPS: out of budget, the
      // whole trail falls back.
      const left = deadline - Date.now();
      if (left <= 0) throw new OsrmError("trail time budget spent");
      const url = buildMatchUrl(baseUrl, chunk.points);
      const match = await requestMatch(url, chunk.points.length, fetchImpl, Math.min(timeoutMs, left));
      answers.push({ offset: chunk.offset, match });
    }
    const summary = summarize(kept, answers);
    if (summary.coverage < MIN_MATCH_COVERAGE) {
      logger.info({ coverage: summary.coverage, points: kept.length }, "OSRM match not confident; using GPS distance");
      return fallback;
    }
    return {
      distanceKm: summary.meters / 1000,
      source: travelledSource(gps.source, summary.unbridgedGap),
      confidence: summary.coverage,
      matchedPolyline: summary.polyline,
      keptPoints: gps.keptPoints,
    };
  } catch (error) {
    logger.warn({ err: error }, "OSRM match failed; using GPS distance");
    return fallback;
  }
}

// ── Encoded polyline (Google algorithm; OSRM polyline6 = precision 6) ───────

/** [lat, lon] pairs. */
export function encodePolyline(coords: [number, number][], precision = 6): string {
  const factor = 10 ** precision;
  let out = "";
  let prevLat = 0;
  let prevLon = 0;
  const encodeValue = (value: number) => {
    let v = value < 0 ? ~(value << 1) : value << 1;
    let s = "";
    while (v >= 0x20) {
      s += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>>= 5;
    }
    return s + String.fromCharCode(v + 63);
  };
  for (const [lat, lon] of coords) {
    const iLat = Math.round(lat * factor);
    const iLon = Math.round(lon * factor);
    out += encodeValue(iLat - prevLat) + encodeValue(iLon - prevLon);
    prevLat = iLat;
    prevLon = iLon;
  }
  return out;
}

/** [lat, lon] pairs. */
export function decodePolyline(encoded: string, precision = 6): [number, number][] {
  const factor = 10 ** precision;
  const coords: [number, number][] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      if (index >= encoded.length) throw new OsrmError("truncated polyline");
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    lat += next();
    lon += next();
    coords.push([lat / factor, lon / factor]);
  }
  return coords;
}
