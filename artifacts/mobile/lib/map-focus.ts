/**
 * What the map camera should do, and when. Pure, so the rules ("once per
 * key", "never fight the person's own panning", "fit in the part the sheet
 * leaves visible") are unit tested with node:test.
 */
import { STREET_ZOOM_DELTA } from "./pickup-precision";

export type LatLng = { latitude: number; longitude: number };
export type MapInsets = { top: number; right: number; bottom: number; left: number };
export type MapSize = { width: number; height: number };
export type MapRegion = LatLng & { latitudeDelta: number; longitudeDelta: number };

/**
 * `polite`: passed over when the person already moved the map.
 * `moving`: a place in it that still moves by itself (the phone's own position).
 * It is not in the key: the map goes along with it, but only until the person
 * moves the map.
 * `asked`: another number means that the page asks about that place. Then it
 * must be seen, also after the person moved the map, until they move it again.
 */
export type MapFocus =
  /**
   * Shows all the points. Runs once per key. A higher `detail` under the same
   * key means there is more to show now (the road arrived): that frames again,
   * unless the person moved the map. A lower one never moves the map.
   */
  | {
      key: string;
      type: "fit";
      points: LatLng[];
      maxZoom?: number;
      detail?: number;
      polite?: boolean;
      moving?: LatLng;
      asked?: number;
    }
  /** Runs once per key; with `once` never again, even after another focus. */
  | {
      key: string;
      type: "center";
      point: LatLng;
      delta?: number;
      once?: boolean;
      polite?: boolean;
      moving?: LatLng;
      asked?: number;
    }
  /** Moves along with the point until the person pans; with `also` it shows both places. */
  | { key: string; type: "follow"; point: LatLng; also?: LatLng };
/**
 * What AppMap itself can ask for as well: the point in the middle, at the zoom
 * the person chose. `also`: a place that must be seen too, or the map moves.
 */
export type CameraTarget = MapFocus | { type: "pan"; point: LatLng; also?: LatLng };

export interface FocusMemory {
  key: string | null;
  point: string;
  insets: string;
  /** The `detail` that was framed last. */
  detail: number;
  /** The person moved the map since the last focus. "asked": and then the page asked about its place. */
  touched: boolean | "asked";
  asked: number;
  doneOnce: readonly string[];
}

export const NO_FOCUS: FocusMemory = {
  key: null,
  point: "",
  insets: "",
  detail: 0,
  touched: false,
  asked: 0,
  doneOnce: [],
};

export const insetsKey = ({ top, right, bottom, left }: MapInsets) => [top, right, bottom, left].map(Math.round).join();

/**
 * Whether the camera must move now. Also moves again when the sheet or top
 * bar changes size (the first frame comes before the sheet is measured), as
 * long as the person has not touched the map. `look`: the map keeps the zoom
 * the person chose, but this place must be seen.
 */
export function planFocus(
  memory: FocusMemory,
  focus: MapFocus | null | undefined,
  insets: MapInsets,
): { run: boolean; look?: LatLng; memory: FocusMemory } {
  if (!focus) return { run: false, memory: { ...memory, key: null } };
  const covered = insetsKey(insets);
  const moving = focus.type === "follow" ? [focus.point, focus.also] : [focus.moving];
  const point = moving.map((p) => p && pointKey(p)).join("|");
  const detail = focus.type === "fit" ? (focus.detail ?? 0) : 0;
  const asked = focus.type === "follow" ? 0 : (focus.asked ?? 0);
  const next = { ...memory, key: focus.key, point, insets: covered, asked };
  if (focus.key !== memory.key) {
    const once = focus.type === "center" && focus.once;
    const done = once && memory.doneOnce.includes(focus.key);
    const doneOnce = once && !done ? [...memory.doneOnce, focus.key] : memory.doneOnce;
    if (done || (focus.type !== "follow" && focus.polite && memory.touched)) {
      return { run: false, memory: { ...next, touched: true, doneOnce } };
    }
    return { run: true, memory: { ...next, detail, touched: false, doneOnce } };
  }
  const changed = covered !== memory.insets || point !== memory.point;
  if ((changed || detail > memory.detail) && !memory.touched) return { run: true, memory: { ...next, detail } };
  const newlyAsked = asked !== memory.asked;
  const touched = memory.touched && newlyAsked ? "asked" : memory.touched;
  const look = newlyAsked || (changed && touched === "asked") ? moving[0] : undefined;
  return { run: false, look, memory: { ...next, touched } };
}

const pointKey = (p: LatLng) => `${p.latitude},${p.longitude}`;

/** Whether what moves by itself in this focus is the phone's own place, not a terminal around it. */
export const movesWithUser = (focus: MapFocus | null | undefined, user: LatLng): boolean =>
  !!focus && focus.type !== "follow" && !!focus.moving && pointKey(focus.moving) === pointKey(user);

/** What RouteMap shows, most important first. */
export function routeMapFocus(input: {
  followDriver?: boolean;
  /** The followed driver is on the way to the pickup: that is shown too. */
  coming?: boolean;
  driver?: LatLng | null;
  pickup?: LatLng;
  /** The person did not choose the pickup: when it moves, that is not a new place to show. */
  pickupMovesByItself?: boolean;
  /** Another number: that pickup is at another place now. That is shown like a first one. */
  pickupPlaceNo?: number;
  /** Another number: the page asks whether that pickup is right. */
  pickupAsked?: number;
  dropoff?: LatLng;
  /** The trip's road, once the server sent it. */
  road?: LatLng[];
  stops?: readonly (LatLng & { id: number | string })[];
  /** The route's own line. */
  path?: LatLng[];
  user?: LatLng | null;
  /** True while `user` is only a placeholder, not a real position. */
  userIsFallback?: boolean;
}): MapFocus | null {
  const { pickup, dropoff, driver, user, road = [], stops = [], path = [] } = input;
  if (input.followDriver && driver) {
    return { key: "follow", type: "follow", point: driver, ...(input.coming && pickup ? { also: pickup } : {}) };
  }
  const own = pickup && input.pickupMovesByItself ? { moving: pickup, asked: input.pickupAsked } : null;
  const pickupKey = own ? `own:${input.pickupPlaceNo ?? 0}` : pickup && pointKey(pickup);
  if (pickup && dropoff) {
    return {
      key: `trip:${pickupKey}|${pointKey(dropoff)}`,
      type: "fit",
      detail: road.length > 0 ? 1 : 0,
      points: [pickup, dropoff, ...road],
      ...own,
    };
  }
  if (stops.length > 0) {
    return {
      key: `stops:${stops.map((s) => s.id).join()}`,
      type: "fit",
      points: [...stops.map(({ latitude, longitude }) => ({ latitude, longitude })), ...path],
    };
  }
  if (dropoff) return { key: `point:${pointKey(dropoff)}`, type: "center", point: dropoff };
  if (pickup) return { key: `point:${pickupKey}`, type: "center", point: pickup, ...own };
  if (user && !input.userIsFallback) return { key: "user", type: "center", point: user, once: true };
  return null;
}

/** South-west and north-east corners: enough to fit any number of points. */
export function boundsCorners(points: readonly LatLng[]): [LatLng, LatLng] | null {
  if (points.length === 0) return null;
  let [south, west, north, east] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of points) {
    south = Math.min(south, p.latitude);
    north = Math.max(north, p.latitude);
    west = Math.min(west, p.longitude);
    east = Math.max(east, p.longitude);
  }
  return [
    { latitude: south, longitude: west },
    { latitude: north, longitude: east },
  ];
}

/** Google's map throws when the padding leaves no room, so some always stays. */
const MIN_VISIBLE = 96;
const FIT_EDGE = 32;
const MIN_FIT = 48;
/** Half a pin and a gap: the lowest pin of a line stands this far above the credit and the round button. */
const PIN_ROOM = 20;

function shrinkPair(a: number, b: number, total: number): [number, number] {
  const from = Math.max(0, a);
  const to = Math.max(0, b);
  const room = total - Math.min(MIN_VISIBLE, total / 2);
  if (from + to <= room) return [from, to];
  const scale = room / (from + to);
  return [Math.floor(from * scale), Math.floor(to * scale)];
}

/** The insets, cut down when they would cover (nearly) the whole map. */
export function usableInsets(insets: MapInsets, size: MapSize): MapInsets {
  const [top, bottom] = shrinkPair(insets.top, insets.bottom, size.height);
  const [left, right] = shrinkPair(insets.left, insets.right, size.width);
  return { top, right, bottom, left };
}

export type CameraMove =
  | { type: "fit"; corners: [LatLng, LatLng]; edge: number }
  | { type: "region"; region: MapRegion }
  | { type: "pan"; point: LatLng };

/** The south-west and north-east corners a move brings into view. */
export function moveCorners(move: CameraMove): [LatLng, LatLng] {
  if (move.type === "fit") return move.corners;
  if (move.type === "pan") return [move.point, move.point];
  const { latitude, longitude, latitudeDelta, longitudeDelta } = move.region;
  return [
    { latitude: latitude - latitudeDelta / 2, longitude: longitude - longitudeDelta / 2 },
    { latitude: latitude + latitudeDelta / 2, longitude: longitude + longitudeDelta / 2 },
  ];
}

const around = (point: LatLng, delta: number): MapRegion => ({
  latitude: point.latitude,
  longitude: point.longitude,
  latitudeDelta: delta,
  longitudeDelta: delta,
});

/** Google's map is a Mercator map. */
const mercator = (latitude: number) => Math.log(Math.tan(Math.PI / 4 + (latitude * Math.PI) / 360));
const latitudeAt = (y: number) => (Math.atan(Math.exp(y)) * 360) / Math.PI - 90;

/** `by` radians of that map further south. */
const southOf = (point: LatLng, by: number): LatLng =>
  by === 0 ? point : { ...point, latitude: latitudeAt(mercator(point.latitude) - by) };

/** The zoom (dp for each radian of that map) that shows the corners as big as they can be in `width` x `height` dp. */
const zoomFor = ([sw, ne]: [LatLng, LatLng], width: number, height: number) =>
  Math.min(
    width / (((ne.longitude - sw.longitude) * Math.PI) / 180),
    height / (mercator(ne.latitude) - mercator(sw.latitude)),
  );

/**
 * The camera move for a focus. `insets` must already be usable ones. `foot`:
 * how high the credit and the round button stand in the part they leave free.
 * Lines end above those, as long as the map is high enough for it.
 *
 * For that the frame reaches further south than what it shows. A bigger
 * padding at the bottom would not hold: Android's map goes back to its own
 * padding right after the move, and that has another middle.
 */
export function cameraMove(focus: CameraTarget, size: MapSize, insets: MapInsets, foot = 0): CameraMove | null {
  if (focus.type === "center") {
    return { type: "region", region: around(focus.point, focus.delta ?? STREET_ZOOM_DELTA) };
  }
  if (focus.type === "follow" && !focus.also) {
    return { type: "region", region: around(focus.point, STREET_ZOOM_DELTA) };
  }
  if (focus.type === "pan") return { type: "pan", point: focus.point };
  const corners = boundsCorners(focus.type === "follow" ? [focus.point, focus.also!] : focus.points);
  if (!corners) return null;
  const [sw, ne] = corners;
  const closest = Math.max(
    STREET_ZOOM_DELTA,
    focus.type === "follow" || focus.maxZoom === undefined ? 0 : (360 / 2 ** focus.maxZoom) * (size.width / 256),
  );
  const middle = {
    latitude: (sw.latitude + ne.latitude) / 2,
    longitude: (sw.longitude + ne.longitude) / 2,
  };
  const width = size.width - insets.left - insets.right;
  const height = size.height - insets.top - insets.bottom;
  const edge = Math.max(0, Math.min(FIT_EDGE, Math.floor((Math.min(width, height) - MIN_FIT) / 2)));
  const room = { width: width - 2 * edge, height: height - 2 * edge };
  const lift = foot > 0 ? Math.max(0, Math.min(foot + PIN_ROOM - edge, room.height - MIN_VISIBLE)) : 0;
  const zoom = zoomFor(corners, room.width, room.height - lift);
  // Not closer than `closest`, and from there on the same zoom: no jump while two places come together.
  const most = zoomFor(moveCorners({ type: "region", region: around(middle, closest) }), width, height);
  if (zoom >= most) return { type: "region", region: around(southOf(middle, lift / 2 / most), closest) };
  return { type: "fit", corners: [southOf(sw, lift / zoom), ne], edge };
}
