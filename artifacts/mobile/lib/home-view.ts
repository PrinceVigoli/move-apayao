/**
 * What the Home sheet says, where a service button leads and what the map
 * frames first. Pure, so it is unit tested with node:test.
 */
import { directionTown, type MapLiveResponse, type MapRoutesResponse } from "@workspace/api-client-react";
import type { ActiveRideCard } from "./active-ride";
import { NO_ETRIKE_COPY } from "./etrike-route";
import {
  homeLines,
  homeStops,
  homeVehicles,
  nextDepartureText,
  nothingOnline,
  toggleFilter,
  type EjeepDirection,
  type HomeFilter,
  type HomeView,
  type LiveState,
  type ServiceKind,
} from "./live-map";
import type { LatLng, MapFocus, MapRegion } from "./map-focus";
import { distanceMeters } from "./terminal-pickup";

export const SERVICE_NAMES: Record<ServiceKind, string> = { ejeep: "E-jeep", etrike: "E-trike", ctrike: "C-trike" };
const SERVICE_SCREENS: Record<ServiceKind, string> = { ejeep: "/ejeep", etrike: "/etrike", ctrike: "/ctrike" };

/** Between Pudtol and Luna: the map before anything is known. */
export const HOME_REGION: MapRegion = {
  latitude: 18.283,
  longitude: 121.372,
  latitudeDelta: 0.15,
  longitudeDelta: 0.15,
};
/** The server's service area reaches this far from that centre. */
const SERVICE_AREA_M = 20_000;
/** Shows about 1.5 km on each side of the person. */
const AROUND_ME_DELTA = 0.027;

/** An old server has nothing to filter: then a button opens the ride's own screen. */
export function servicePress(
  state: LiveState,
  filter: HomeFilter,
  tapped: ServiceKind,
): { filter: HomeFilter } | { href: string } {
  return state === "off" ? { href: SERVICE_SCREENS[tapped] } : { filter: toggleFilter(filter, tapped) };
}

/** Names only the lines that are really on the map, so with a filter only that ride's. */
export function linesText(
  routes: MapRoutesResponse | undefined,
  { filter, routeId }: Pick<HomeView, "filter" | "routeId">,
): string {
  const shows = (service: ServiceKind) => filter === "all" || filter === service;
  const only = filter === "etrike" ? routeId : null;
  const ejeep = shows("ejeep") && routes?.ejeep?.directions.some((d) => d.line);
  const etrike =
    shows("etrike") && routes?.etrikeRoutes.some((r) => r.line && (only === null || r.id === only));
  if (ejeep && etrike) return "The lines show where the e-jeep and e-trikes pass.";
  if (ejeep) return "The lines show where the e-jeep passes.";
  return etrike ? "The lines show where the e-trikes pass." : "";
}

export interface HomeSheet {
  title: string;
  text: string | null;
  /** The "Search a place or tap the map" row. */
  search: boolean;
  /** What to pick with chips. */
  choose: "route" | "direction" | null;
  button: { title: string; href: string } | null;
}

export function homeSheet(input: {
  routes: MapRoutesResponse | undefined;
  /** Null while the vehicles cannot be trusted. */
  live: MapLiveResponse | null;
  view: HomeView;
  /** An e-jeep is on the road, so its direction is known. */
  running: boolean;
  /** The ride the passenger is in: its card is just above. */
  riding: ActiveRideCard["kind"] | null;
}): HomeSheet {
  const { routes, live, view } = input;
  const empty = nothingOnline(live);
  const emptyWords = {
    title: input.riding ? "No other rides online right now" : "No rides online right now",
    text: live && [nextDepartureText(live), linesText(routes, view)].filter(Boolean).join(" "),
  };
  const timetable = { title: "See the e-jeep timetable", href: SERVICE_SCREENS.ejeep };

  if (view.filter === "ejeep") {
    const known = live && !live.unavailable.includes("ejeep") ? live : null;
    const none = known?.ejeep.online === 0;
    const words = {
      // On board, "You are on the e-jeep" stands just above: only its phone is silent.
      title: none && input.riding !== "ticket" ? "No e-jeep online right now" : SERVICE_NAMES.ejeep,
      text: known && !input.running ? nextDepartureText(known) : null,
    };
    const both = (routes?.ejeep?.directions.length ?? 0) > 1;
    return {
      ...(empty ? emptyWords : words),
      search: false,
      choose: both && !input.running ? "direction" : null,
      button: timetable,
    };
  }

  if (view.filter === "etrike") {
    const route = routes?.etrikeRoutes.find((r) => r.id === view.routeId);
    const none = live && !live.unavailable.includes("etrikes") && homeVehicles(live, view).length === 0;
    const words = {
      title: route?.name ?? SERVICE_NAMES.etrike,
      text: none ? (route ? NO_ETRIKE_COPY : "No e-trike online right now") : null,
    };
    return {
      ...(empty ? emptyWords : words),
      search: false,
      choose: (routes?.etrikeRoutes.length ?? 0) > 1 ? "route" : null,
      button: route
        ? { title: "See the stops", href: `${SERVICE_SCREENS.etrike}/${route.id}` }
        : { title: "See the e-trike routes", href: SERVICE_SCREENS.etrike },
    };
  }

  if (empty) return { ...emptyWords, search: false, choose: null, button: timetable };
  const noCtrike =
    view.filter === "ctrike" && live && !live.unavailable.includes("ctrikes") && live.ctrikes.online === 0;
  return {
    title: "Where to?",
    // The passenger's own c-trike is not free for others, but it is there.
    text: noCtrike ? `No ${input.riding === "trip" ? "other " : ""}c-trike online right now` : null,
    search: true,
    choose: null,
    button: null,
  };
}

/** Room for the map between the top bar and the sheet. */
const MAP_GAP = 24;

/** The sheet takes at most 60% of the screen, and does not cover the buttons and notices at the top. */
export function sheetMaxHeight(windowHeight: number, topHeight: number, tabBar: number): number {
  const room = windowHeight - topHeight - tabBar - MAP_GAP;
  return Math.max(windowHeight * 0.3, Math.min(windowHeight * 0.6, room));
}

/** This much of the map stays free over the sheet of a trip: its road and both pins fit in there. */
const TRIP_MAP_ROOM = 120;

/**
 * On the c-trike booking page with both places set: the places, the note and
 * the price in one view. For that the sheet may take up to 68% of the screen,
 * but only as far as the map keeps its room.
 */
export function tripSheetMaxHeight(windowHeight: number, topHeight: number): number {
  const higher = Math.min(windowHeight * 0.68, windowHeight - topHeight - TRIP_MAP_ROOM);
  return Math.max(sheetMaxHeight(windowHeight, topHeight, 0), higher);
}

/** This much of the list above a pinned bar stays in view. */
const LIST_PEEK = 72;

/** For a sheet with a pinned bar: with very large text the bar alone can be higher than usual. */
export function barSheetMaxHeight(windowHeight: number, topHeight: number, barHeight: number): number {
  const underBack = windowHeight - topHeight - 8;
  return Math.max(sheetMaxHeight(windowHeight, topHeight, 0), Math.min(barHeight + LIST_PEEK, underBack));
}

/** This much of the tracking map stays free between the green bar and the panel. */
const TRACK_MAP_ROOM = 160;

/**
 * The panel on the tracking page is no long list: on a tall phone all of it
 * stays in view. On a small one, or with large text, it scrolls like any sheet.
 * Its bar with Emergency is always whole, even over a very long title.
 */
export function trackSheetMaxHeight(pageHeight: number, topHeight: number, barHeight: number): number {
  return Math.max(
    barSheetMaxHeight(pageHeight, topHeight, barHeight),
    pageHeight - topHeight - TRACK_MAP_ROOM,
    barHeight,
  );
}

/** The chips for "Going to:". */
export const DIRECTIONS: readonly { direction: EjeepDirection; label: string }[] = (
  ["to_asc", "to_pudtol"] as const
).map((direction) => ({ direction, label: directionTown(direction) }));

/**
 * What the map shows first, and after a filter is chosen. `asked`: the
 * person asked where they are before a position was known (new for each tap).
 * While that counts, the chosen line only comes back because the position is
 * gone: a map they moved stays then. `chipPresses`: how often a route chip was
 * pressed. Each press shows its route, also when that is the chosen one.
 */
export function homeFocus(
  routes: MapRoutesResponse | undefined,
  view: HomeView,
  user: LatLng | null,
  asked: number | null = null,
  chipPresses = 0,
): MapFocus | null {
  if (asked !== null && user) return { key: `asked:${asked}`, type: "center", point: user, once: true };
  const own = view.filter === "ejeep" || view.filter === "etrike";
  if (!own && user) {
    const from = { lat: HOME_REGION.latitude, lon: HOME_REGION.longitude };
    if (distanceMeters(from, { lat: user.latitude, lon: user.longitude }) <= SERVICE_AREA_M) {
      return { key: "me", type: "center", point: user, delta: AROUND_ME_DELTA, once: true, polite: true };
    }
  }
  const shown: HomeView = own ? view : { ...view, filter: "all" };
  const points = [
    ...homeLines(routes, shown).flatMap((line) => line.coords),
    ...homeStops(routes, shown).map(({ latitude, longitude }) => ({ latitude, longitude })),
  ];
  if (points.length === 0) return null;
  if (!own) return { key: "all", type: "fit", points, polite: true };
  const key = view.filter === "etrike" && view.routeId !== null ? `etrike:${view.routeId}:${chipPresses}` : view.filter;
  return { key, type: "fit", points, polite: asked !== null };
}
