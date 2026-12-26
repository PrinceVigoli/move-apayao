/**
 * What an e-jeep ticket and its map say: where the e-jeep is on this
 * passenger's own trip, how a ticket ended, and when their place can be
 * shared. Pure, so it is unit tested with node:test.
 */
import {
  formatManilaDay,
  formatManilaTime,
  getManilaDate,
  type FixedLoopReservation,
  type FixedLoopRun,
  type FixedLoopService,
  type MapRoutesResponse,
} from "@workspace/api-client-react";
import type { MapPointPin } from "@/components/map/AppMap";
import { ejeepPin } from "./ejeep-booking";
import type { MapStopPin, MapVehiclePin } from "./map-pins";
import { ON_ROUTE_M, snapToRoute, type LatLon, type RouteLine } from "./route-point";
import type { StatusToneName } from "./status-labels";

type Ticket = FixedLoopReservation;

const HOUR_MS = 60 * 60_000;
/** The server calls a position newer than this fresh. */
const FRESH_MS = 60_000;
/** Later than this, the server takes no more bookings for a trip and the driver's home leaves it out. */
const LATE_DEPARTURE_MS = 20 * 60_000;

const runOver = (run: FixedLoopRun): boolean => run.status === "completed" || run.status === "cancelled";

/** The trip can still come, or is on the road with them. */
export function ticketLive(ticket: Ticket): boolean {
  return (ticket.status === "confirmed" || ticket.status === "boarded") && !runOver(ticket.run);
}

/** It did not start, long after its time. It can still come, so the ticket stays open. `known`: the ticket is an answer of now. */
export function didNotLeave({ status, run }: Ticket, known: boolean, nowMs: number): boolean {
  if (status !== "confirmed" || run.status !== "scheduled") return false;
  // The phone's clock can be wrong. An old server does not say it.
  if (known && run.pickupOpen !== undefined) return !run.pickupOpen;
  return nowMs - Date.parse(run.departureAt) > LATE_DEPARTURE_MS;
}

/** Only with an answer of now: without one the phone cannot know whether it left. */
export function didNotLeaveText(run: FixedLoopRun, nowMs: number): { title: string; detail: string } {
  const time = formatManilaTime(run.departureAt);
  const date = getManilaDate(new Date(run.departureAt));
  const which = date === getManilaDate(new Date(nowMs)) ? `${time} e-jeep` : `e-jeep of ${formatManilaDay(date)} at ${time}`;
  return { title: `The ${which} did not leave on time.`, detail: "It may not come." };
}

/** Where somebody on board gets off. The server's words for a place on the road begin with "Between", "After" or "Before". */
function getOffText({ dropoff, dropoffName }: Ticket): string {
  if (dropoff?.kind === "tell_driver") return "Tell the driver where to stop.";
  const place = dropoff?.kind === "spot" ? dropoffName.charAt(0).toLowerCase() + dropoffName.slice(1) : `at ${dropoffName}`;
  return `You get off ${place}.`;
}

/** What to do with an open ticket. `known`: the ticket is an answer of now. */
export function ticketNotice(ticket: Ticket, known: boolean, nowMs: number): { tone: "info" | "warning"; text: string } {
  if (ticket.status === "boarded") return { tone: "info", text: `You are on board. ${getOffText(ticket)}` };
  const late = didNotLeave(ticket, known, nowMs);
  if (late && known) {
    const { title, detail } = didNotLeaveText(ticket.run, nowMs);
    return { tone: "warning", text: `${title} ${detail} If it does, show this reference to the driver.` };
  }
  const show = `Show this reference to the driver. The time is when the e-jeep leaves ${ticket.run.stops[0]?.name ?? "the first stop"}.`;
  return { tone: "info", text: late ? show : `${show} Track it to see when it is near you.` };
}

/** Nobody said whether they rode: they may have, so it is not called a no-show. */
const notMarked = (ticket: Ticket): boolean => ticket.status === "no_show" && ticket.noShowSource === "run_end";

/** The words and colour of the status, where the usual ones would be wrong. */
export function ticketPill(ticket: Ticket): { label?: string; tone?: StatusToneName } {
  return notMarked(ticket) ? { label: "Trip ended", tone: "neutral" } : {};
}

/** How it ended, or null while it is live. */
export function ticketEndText(ticket: Ticket): string | null {
  if (notMarked(ticket)) return "The trip ended before the driver marked you on board.";
  if (ticket.status === "no_show") {
    return ticket.noShowSource === "driver" ? "The driver marked you as not there." : "You were not marked on board.";
  }
  // The driver's cancel leaves no reason on the reservation. With one, the passenger cancelled first.
  if (ticket.run.status === "cancelled" && !ticket.cancelReasonCode) return "This trip was cancelled.";
  if (ticket.status === "cancelled") return "This reservation was cancelled.";
  return ticketLive(ticket) ? null : "This trip is finished.";
}

/** "Seat 04 · Standing S1". */
export function placesText({ seats, standing }: Pick<Ticket, "seats" | "standing">): string {
  const parts = [
    seats.length > 0 && `${seats.length === 1 ? "Seat" : "Seats"} ${seats.map((n) => String(n).padStart(2, "0")).join(", ")}`,
    standing.length > 0 && `Standing ${standing.map((n) => `S${n}`).join(", ")}`,
  ];
  return parts.filter(Boolean).join(" · ") || "None";
}

/** The server's own words for "I'll tell the driver" are about the passenger, not to them. */
export function dropoffText(ticket: Ticket): string {
  return ticket.dropoff?.kind === "tell_driver" ? "Tell the driver where to stop" : ticket.dropoffName;
}

export type SharingWindow = { state: "off" } | { state: "early"; text: string } | { state: "open" };

/** When the server takes the passenger's place: from an hour before departure, until they are on board. */
export function sharingWindow(ticket: Ticket, nowMs: number): SharingWindow {
  const { run } = ticket;
  if (ticket.status !== "confirmed" || runOver(run) || nowMs > Date.parse(run.arrivalAt) + HOUR_MS) return { state: "off" };
  const opensMs = Date.parse(run.departureAt) - HOUR_MS;
  if (nowMs >= opensMs) return { state: "open" };
  const opens = new Date(opensMs);
  const date = getManilaDate(opens);
  const day = date === getManilaDate(new Date(nowMs)) ? "" : ` on ${formatManilaDay(date)}`;
  return { state: "early", text: `You can share your location${day} from ${formatManilaTime(opens.toISOString())}.` };
}

export interface TrackInput {
  ticket: Ticket;
  /** `ticket` is an answer of now. An old one can miss that the trip started. */
  ticketKnown: boolean;
  service: FixedLoopService | null | undefined;
  /** Whether `service` tells how it is now. */
  answer: "known" | "loading" | "offline" | "failed";
  /** The road of this trip; null when there is none to measure on. */
  line: RouteLine | null;
  nowMs: number;
}

export interface TrackView {
  title: string;
  detail: string | null;
  /** When the e-jeep was last seen, while that is old. */
  seen?: string;
  /** This trip's own e-jeep; never one that is on another trip. */
  vehicle: MapVehiclePin | null;
}

const NO_ANSWER = {
  loading: { title: "Looking for your e-jeep…", detail: null },
  offline: { title: "No signal", detail: "The e-jeep will show here when it's back." },
  failed: { title: "Can't update where the e-jeep is right now.", detail: null },
} as const;

/** Before the trip starts. The timetable is true without signal too. */
function plannedView(ticket: Ticket, answer: TrackInput["answer"], nowMs: number): TrackView {
  const { run } = ticket;
  const gone = didNotLeave(ticket, answer === "known", nowMs);
  if (gone && answer === "known") return { ...didNotLeaveText(run, nowMs), vehicle: null };
  const time = formatManilaTime(run.departureAt);
  const date = getManilaDate(new Date(run.departureAt));
  const late = Date.parse(run.departureAt) < nowMs;
  const day = date === getManilaDate(new Date(nowMs)) ? "" : `${formatManilaDay(date)} at `;
  const title = late
    ? `Your e-jeep was planned for ${day}${time}.`
    : `Your e-jeep leaves ${day ? `on ${day}` : "at "}${time}.`;
  const shows = "It will show here when the trip starts.";
  const detail =
    answer === "offline"
      ? `${NO_ANSWER.offline.title}.${gone ? "" : ` ${NO_ANSWER.offline.detail}`}`
      : answer === "failed"
        ? NO_ANSWER.failed.title
        : gone
          ? NO_ANSWER.loading.title
          : late && answer === "known"
            ? `It has not started yet. ${shows}`
            : shows;
  return { title, detail, vehicle: null };
}

/** The e-jeep drove past their place, though the driver has not reached the next stop yet. */
function drovePast(line: RouteLine | null, spot: LatLon | null, service: FixedLoopService, segment: number, nowMs: number): boolean {
  const { location } = service;
  const stop = line?.stops[segment];
  if (!line || !location || isOld(location.updatedAt, nowMs) || (!spot && !stop?.pinned)) return false;
  // On a road driven twice, only the pass between these two stops counts.
  const inSegment = (place: LatLon) => snapToRoute(line, place).find((p) => p.afterStop === segment);
  const vehicle = inSegment(location);
  const mineM = spot ? inSegment(spot)?.alongM : stop!.alongM;
  return !!vehicle && mineM !== undefined && vehicle.distanceM <= ON_ROUTE_M && vehicle.alongM > mineM + ON_ROUTE_M;
}

/** Either way round: the phone's clock can be wrong. */
const isOld = (updatedAt: string, nowMs: number): boolean => Math.abs(nowMs - Date.parse(updatedAt)) >= FRESH_MS;

/** "Now at Dagupan Gym · 2 stops before you". */
function whereText(ticket: Ticket, run: FixedLoopRun, service: FixedLoopService, line: RouteLine | null, nowMs: number): string {
  const at = run.currentStopIndex;
  const now = `Now at ${run.stops[at]?.name ?? "a stop"}`;
  const aboard = ticket.status === "boarded";
  const place = aboard ? ticket.dropoff : ticket.pickup;
  if (aboard && place?.kind === "tell_driver") return now;
  const spot =
    place?.kind === "spot" && place.segment !== null && place.lat !== null && place.lon !== null
      ? { lat: place.lat, lon: place.lon, segment: place.segment }
      : null;
  const left = (spot ? spot.segment : aboard ? ticket.dropoffIndex : ticket.pickupIndex) - at;
  // At the first stop a trip is "boarding"; on the road it has left there.
  if (!aboard && !spot && at === 0 && left === 0) return `The e-jeep has left ${ticket.pickupName}, where you get on.`;
  if (left < 0 || (left === 0 && drovePast(line, spot, service, at, nowMs))) {
    return aboard ? now : `${now} · it has passed where you get on`;
  }
  // A spot lies after its stop, so with no stops left it is the next place.
  if (!spot && left === 0) return aboard ? `${now} · you get off here` : "The e-jeep is at your stop.";
  if (left === (spot ? 0 : 1)) return `${now} · ${aboard ? "you get off next" : spot ? "you are next" : "your stop is next"}`;
  return `${now} · ${left} ${left === 1 ? "stop" : "stops"} before you${aboard ? " get off" : ""}`;
}

/** The words and the e-jeep on a ticket's map. */
export function ticketTrack({ ticket, ticketKnown, service, answer, line, nowMs }: TrackInput): TrackView {
  const ended = ticketEndText(ticket);
  if (ended) return { title: ended, detail: null, vehicle: null };
  const run = answer === "known" && service?.activeRun?.id === ticket.run.id ? service.activeRun : null;
  if (!service || !run) {
    if (ticket.run.status === "scheduled") {
      return plannedView(ticket, answer === "known" && !ticketKnown ? "loading" : answer, nowMs);
    }
    if (answer !== "known") return { ...NO_ANSWER[answer], vehicle: null };
    return { title: "The e-jeep is not on this trip now.", detail: null, vehicle: null };
  }

  const pin = ejeepPin(service);
  const old = !!service.location && isOld(service.location.updatedAt, nowMs);
  const boarding = run.status === "boarding";
  const aboard = ticket.status === "boarded";
  const detail = [
    aboard && "You are on board.",
    aboard && ticket.dropoff?.kind === "tell_driver" && "Tell the driver where to stop.",
    boarding && `Leaves at ${formatManilaTime(run.departureAt)}.`,
    !service.location && "Waiting for the e-jeep's position.",
  ];
  return {
    title: boarding ? `Boarding at ${run.stops[run.currentStopIndex]?.name ?? "the first stop"}` : whereText(ticket, run, service, line, nowMs),
    detail: detail.filter(Boolean).join(" ") || null,
    ...(old && { seen: `Last seen at ${formatManilaTime(service.location!.updatedAt)}.` }),
    vehicle: pin && { ...pin, old },
  };
}

/** Where they get on and off, for the map. */
export function ticketPoints(ticket: Ticket): MapPointPin[] {
  const pin = (id: "board" | "alight", title: string, place: Ticket["pickup"], index: number): MapPointPin[] => {
    const at = place ?? ticket.run.stops[index];
    return at?.lat == null || at.lon == null ? [] : [{ id, title, latitude: at.lat, longitude: at.lon }];
  };
  return [
    ...pin("board", "You get on here", ticket.pickup, ticket.pickupIndex),
    ...pin("alight", "You get off here", ticket.dropoff, ticket.dropoffIndex),
  ];
}

/** The trip's own stops. A trip from before a stop got its pin takes the pin from the map. */
export function tripStopPins(run: FixedLoopRun, routes: MapRoutesResponse | undefined): MapStopPin[] {
  const known = routes?.ejeep?.directions.flatMap((direction) => direction.stops) ?? [];
  return run.stops.flatMap((stop, i): MapStopPin[] => {
    const at = stop.lat != null && stop.lon != null ? stop : known.find((other) => other.key === stop.key);
    if (at?.lat == null || at.lon == null) return [];
    return [
      {
        id: stop.key,
        number: i + 1,
        line: "ejeep",
        name: stop.name,
        latitude: at.lat,
        longitude: at.lon,
        badge: "",
        selected: false,
        accessibilityLabel: `${stop.name}, e-jeep stop`,
      },
    ];
  });
}
