/**
 * What the Home pop-ups say for a tapped vehicle or a tapped place, and which
 * buttons they offer. Pure, so it is unit tested with node:test.
 */
import type {
  MapLine,
  MapLiveCtrike,
  MapLiveEjeep,
  MapLiveEtrike,
  MapLiveResponse,
  MapRoutesResponse,
} from "@workspace/api-client-react";
import { FIRST_DRIVER_NOTE } from "./ctrike-view";
import { kmText } from "./fare-view";
import { departurePlace, type HomeFilter } from "./live-map";
import type { LatLng } from "./map-focus";
import { formatReceiptPeso } from "./receipt-view";
import { distanceMeters } from "./terminal-pickup";

export interface PopupButton {
  title: string;
  pathname: "/ejeep" | "/etrike" | "/etrike/[id]" | "/ctrike";
  params: Record<string, string>;
}

export interface VehiclePopup {
  title: string;
  lines: string[];
  note: string | null;
  /** The first one is the main button. */
  buttons: PopupButton[];
  gone: boolean;
}

export const GONE_COPY = "This ride is no longer online.";
const NO_UPDATE_COPY = "Can't update live rides";
const NO_LINE_COPY = "Pick a stop to get on. Pick-up along the road is not ready yet.";
const FULL_COPY = "Full right now";
/** A vehicle missing from this many answers is gone; one can be a hiccup. */
export const GONE_AFTER = 2;

type Vehicle =
  | { service: "ejeep"; data: MapLiveEjeep }
  | { service: "etrike"; data: MapLiveEtrike }
  | { service: "ctrike"; data: MapLiveCtrike };

/** The vehicle a pop-up is about, as last seen. */
export interface OpenVehicle {
  pinId: string;
  vehicle: Vehicle;
  /** `generatedAt` of the last answer looked at. */
  answer: string;
  /** Answers without it since then. */
  missed: number;
}

function findVehicle(live: MapLiveResponse, pinId: string): Vehicle | null {
  const id = pinId.slice(pinId.indexOf("-") + 1);
  if (pinId.startsWith("ejeep-")) {
    const data = live.ejeep.vehicles.find((v) => String(v.id) === id);
    return data ? { service: "ejeep", data } : null;
  }
  if (pinId.startsWith("etrike-")) {
    const data = live.etrikes.vehicles.find((v) => String(v.id) === id);
    return data ? { service: "etrike", data } : null;
  }
  const data = live.ctrikes.vehicles.find((v) => v.driverId === id);
  return data ? { service: "ctrike", data } : null;
}

const PARTS = { ejeep: "ejeep", etrike: "etrikes", ctrike: "ctrikes" } as const;
const canTell = (live: MapLiveResponse | null, vehicle: Vehicle): live is MapLiveResponse =>
  !!live && !live.unavailable.includes(PARTS[vehicle.service]);

export function openVehicle(live: MapLiveResponse, pinId: string): OpenVehicle | null {
  const vehicle = findVehicle(live, pinId);
  return vehicle && { pinId, vehicle, answer: live.generatedAt, missed: 0 };
}

/** Keeps an open pop-up up to date. The same object when nothing changed. */
export function followVehicle(open: OpenVehicle, live: MapLiveResponse | null): OpenVehicle {
  if (!canTell(live, open.vehicle)) return open;
  const vehicle = findVehicle(live, open.pinId);
  if (vehicle) {
    if (vehicle.data === open.vehicle.data && open.missed === 0) return open;
    return { ...open, vehicle, answer: live.generatedAt, missed: 0 };
  }
  return live.generatedAt === open.answer
    ? open
    : { ...open, answer: live.generatedAt, missed: open.missed + 1 };
}

export function vehiclePopup(
  open: OpenVehicle,
  context: {
    /** Null while the vehicles cannot be trusted. */
    live: MapLiveResponse | null;
    routes: MapRoutesResponse | undefined;
    /** The person's real position, or null. */
    user: LatLng | null;
  },
): VehiclePopup {
  if (open.missed >= GONE_AFTER) return { title: GONE_COPY, lines: [], note: null, buttons: [], gone: true };
  const { vehicle } = open;
  const { live, routes } = context;
  const now = canTell(live, vehicle) ? live : null;
  const view =
    vehicle.service === "ejeep"
      ? ejeepView(vehicle.data, now, routes)
      : vehicle.service === "etrike"
        ? etrikeView(vehicle.data, routes)
        : ctrikeView(vehicle.data, context.user);
  if (now) return { ...view, gone: false };
  // Without news only the timetable and the stops still help.
  const still = view.buttons.filter((b) => b.pathname !== "/ctrike" && !b.params.pickup);
  return { title: view.title, lines: [NO_UPDATE_COPY], note: null, buttons: still, gone: false };
}

type View = Omit<VehiclePopup, "gone">;

const RESERVE: PopupButton = { title: "Reserve a seat", pathname: "/ejeep", params: {} };
/** An old server's line has no places for its stops: then nobody can get on between them. */
const canPickOn = (line: MapLine | null | undefined): boolean => !!line && line.stopMeasuresM.length > 1;
const joined = (parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(" · ");

function ejeepView(v: MapLiveEjeep, live: MapLiveResponse | null, routes: MapRoutesResponse | undefined): View {
  const title = routes?.ejeep?.name ?? "E-jeep";
  if (!live) return { title, lines: [], note: null, buttons: [RESERVE] };
  const resting = v.status === "between_trips";
  const next = live.nextEjeepDeparture;
  const runId = resting ? next?.runId : v.runId;
  const direction = resting ? next?.direction : v.direction;
  const full = !resting && v.placesFree === 0;

  let text: string;
  if (resting) {
    const place = departurePlace(live);
    text = place ? `Next trip leaves ${place}` : "No more e-jeep trips today.";
  } else {
    const places = v.placesFree === null ? null : `${v.placesFree} of ${v.capacity} places free`;
    const heading = v.status === "boarding" ? "Boarding now" : v.nextStopName && `Now heading to ${v.nextStopName}`;
    text = joined([heading, full ? FULL_COPY : places]);
  }
  const lines = text ? [text] : [];

  if (runId == null || full) return { title, lines, note: null, buttons: [RESERVE] };
  const line = routes?.ejeep?.directions.find((d) => d.direction === direction)?.line;
  if (!canPickOn(line)) return { title, lines, note: NO_LINE_COPY, buttons: [{ ...RESERVE, title: "Choose a stop" }] };
  return { title, lines, note: null, buttons: [ejeepPickup({ runId: String(runId) }), RESERVE] };
}

function etrikeView(v: MapLiveEtrike, routes: MapRoutesResponse | undefined): View {
  const route = routes?.etrikeRoutes.find((r) => r.id === v.routeId);
  // "₱15", with cents only when there are any. Routes saved from an old server have no fare (0).
  const fare = route && route.fare > 0 && `${formatReceiptPeso(route.fare).replace(/\.00$/, "")}, pay on board`;
  const lines = [joined([fare, v.directionLabel]), v.full && FULL_COPY, v.plateNumber?.trim()].filter(
    (text): text is string => !!text,
  );
  const stops: PopupButton = { title: "See the stops", pathname: "/etrike/[id]", params: { id: String(v.routeId) } };
  // A route the phone does not know yet: nobody can tell if it has a road line.
  if (!route) return { title: v.routeName, lines, note: null, buttons: [stops] };
  return {
    title: v.routeName,
    lines,
    ...(!canPickOn(route.line)
      ? { note: NO_LINE_COPY, buttons: [{ ...stops, title: "Choose a stop" }] }
      : { note: null, buttons: [etrikePickup(v.routeId, {}), stops] }),
  };
}

function ctrikeView(v: MapLiveCtrike, user: LatLng | null): View {
  const stars = v.isNewDriver || !(v.rating > 0) ? "New driver" : `★ ${v.rating.toFixed(1)}`;
  const colour = v.vehicleColor?.trim();
  const km = user && distanceMeters({ lat: user.latitude, lon: user.longitude }, v) / 1000;
  return {
    title: `${v.firstName?.trim() || "C-trike driver"} · ${stars}`,
    lines: [
      joined([
        colour ? `${colour[0]!.toUpperCase()}${colour.slice(1)} c-trike` : "C-trike",
        v.plateNumber?.trim(),
        km !== null && `${kmText(km)} away`,
      ]),
    ],
    note: FIRST_DRIVER_NOTE,
    buttons: [{ title: "Book a c-trike", pathname: "/ctrike", params: {} }],
  };
}

/** The screens open their "Where will you get on?" step when `pickup` is set. */
const ejeepPickup = (params: Record<string, string>): PopupButton => ({
  title: "Pick me up here",
  pathname: "/ejeep",
  params: { pickup: "1", ...params },
});
const etrikePickup = (routeId: number, params: Record<string, string>): PopupButton => ({
  title: "Pick me up here",
  pathname: "/etrike/[id]",
  params: { id: String(routeId), pickup: "1", ...params },
});

export interface PointPopup {
  title: string;
  /** How the place is marked on the map. */
  pin: "dropoff" | "board";
  note: string | null;
  /** Ask "Which route?" first. */
  chooseRoute: boolean;
  buttons: PopupButton[];
}

/** After a tap on the map: go there by c-trike, or get on there. */
export function pointPopup(input: {
  filter: HomeFilter;
  routes: MapRoutesResponse | undefined;
  routeId: number | null;
  point: LatLng;
  /** The name of a place that was tapped. */
  name: string | null;
  /** New for every tap, so the booking screen fills the place in once. */
  key: string;
}): PointPopup {
  const { filter, routes, routeId, point, name } = input;
  const lat = String(point.latitude);
  const lon = String(point.longitude);
  const base = { title: name || "Pinned spot", note: null, chooseRoute: false };

  if (filter === "all" || filter === "ctrike") {
    const params = { destLat: lat, destLon: lon, ...(name ? { destLabel: name } : {}), key: input.key };
    return { ...base, pin: "dropoff", buttons: [{ title: "Go here by c-trike", pathname: "/ctrike", params }] };
  }
  if (filter === "ejeep") {
    return routes?.ejeep?.directions.some((d) => canPickOn(d.line))
      ? { ...base, pin: "board", buttons: [ejeepPickup({ lat, lon })] }
      : { ...base, pin: "board", note: NO_LINE_COPY, buttons: [{ ...RESERVE, title: "Choose a stop" }] };
  }
  if (!routes?.etrikeRoutes.length) {
    return { ...base, pin: "board", buttons: [{ title: "See the e-trike routes", pathname: "/etrike", params: {} }] };
  }
  if (routeId === null) return { ...base, pin: "board", chooseRoute: true, buttons: [] };
  return canPickOn(routes.etrikeRoutes.find((r) => r.id === routeId)?.line)
    ? { ...base, pin: "board", buttons: [etrikePickup(routeId, { lat, lon })] }
    : {
        ...base,
        pin: "board",
        note: NO_LINE_COPY,
        buttons: [{ title: "Choose a stop", pathname: "/etrike/[id]", params: { id: String(routeId) } }],
      };
}
