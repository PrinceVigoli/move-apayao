/**
 * The passenger's rides that are on now or coming up, as cards for Home and
 * My rides: a c-trike trip, a wait for an e-trike, e-jeep tickets. Pure, so
 * it is unit tested with node:test; hooks/useActiveRide.ts feeds it.
 */
import {
  directionTown,
  formatManilaDay,
  formatManilaTime,
  getManilaDate,
  manilaDatePlus,
  type EtrikeWait,
  type FixedLoopReservation,
  type Trip,
} from "@workspace/api-client-react";
import { tripSearchingTitle } from "./ctrike-view";
import { didNotLeave, didNotLeaveText } from "./ejeep-ticket";
import { waitEndsText } from "./etrike-wait";
import { isOfflineFailure } from "./offline-errors";
import { offerOut } from "./old-server";
import { cleanAddress } from "./place-label";

export const ACTIVE_RIDE_POLL_MS = 15_000;
/** A ticket is "Right now" from this long before departure. */
const SOON_MS = 60 * 60_000;
/** Without signal, a saved ticket goes this long after the planned arrival. */
const SAVED_TICKET_GRACE_MS = 60 * 60_000;

export interface ActiveRideCard {
  kind: "trip" | "wait" | "ticket";
  id: number;
  heading: "Right now" | "Coming up" | "Late" | "Planned";
  title: string;
  detail: string | null;
  /** When a wait ends: a line of its own, never cut off. */
  ends?: string;
  href: string;
  /** A driver has accepted, or the passenger is on board: this vehicle is taken. */
  riding: boolean;
}

export interface ActiveRideInput {
  trips?: readonly Trip[];
  /** The driver of the accepted trip. Ignored until a driver has accepted. */
  driverName?: string | null;
  wait?: EtrikeWait | null;
  reservations?: readonly FixedLoopReservation[];
  /** No answer from the server: this is what the phone saved. */
  saved: boolean;
  /** The tickets are an answer of now, so one that did not start really did not. */
  ticketsKnown: boolean;
  nowMs: number;
}

function tripCard(trip: Trip, driverName: string | null | undefined): ActiveRideCard | null {
  const place = cleanAddress(trip.dropoffAddress) || "your destination";
  const card = (title: string, detail = `To ${place}`): ActiveRideCard => ({
    kind: "trip",
    id: trip.id,
    heading: "Right now",
    title,
    detail,
    href: `/trip/${trip.id}`,
    riding: trip.status !== "requested" && !offerOut(trip),
  });
  // An offer is out: no driver has accepted, so none is named.
  if (offerOut(trip)) {
    return card("Waiting for a driver to accept…");
  }
  switch (trip.status) {
    case "requested":
      return card(tripSearchingTitle(trip.requestedClass));
    case "accepted":
      return card(`${driverName?.trim().split(/\s+/)[0] || "Your driver"} is on the way`);
    case "arrived":
      return card(
        `Your ${(trip.vehicleClass ?? trip.requestedClass) === "etrike" ? "e-trike" : "c-trike"} is here`,
        "Check the plate and colour, then get in.",
      );
    case "in_progress":
      return card(`On the way to ${place}`, "Pay the driver in cash.");
    default:
      return null;
  }
}

function waitCard(wait: EtrikeWait, saved: boolean, nowMs: number): ActiveRideCard | null {
  if (wait.status !== "waiting") return null;
  if (saved && Date.parse(wait.expiresAt) <= nowMs) return null;
  return {
    kind: "wait",
    id: wait.id,
    heading: "Right now",
    title: "You are waiting for an e-trike",
    // The answer has no name for a stop.
    detail: wait.spot?.label ?? null,
    ends: waitEndsText(wait, nowMs),
    href: `/etrike/${wait.routeId}`,
    riding: false,
  };
}

function departureText(departureAt: string, nowMs: number): string {
  const time = formatManilaTime(departureAt);
  const today = getManilaDate(new Date(nowMs));
  const date = getManilaDate(new Date(departureAt));
  if (date === today) return time;
  return `${date === manilaDatePlus(today, 1) ? "Tomorrow" : formatManilaDay(date)}, ${time}`;
}

/** Still ahead or running. The old server sends every ticket, also of earlier days, so filter here too. */
function isOpenTicket(ticket: FixedLoopReservation, saved: boolean, nowMs: number): boolean {
  if (ticket.status !== "confirmed" && ticket.status !== "boarded") return false;
  if (ticket.run.status === "completed" || ticket.run.status === "cancelled") return false;
  if (ticket.run.serviceDate < getManilaDate(new Date(nowMs))) return false;
  return !saved || Date.parse(ticket.run.arrivalAt) + SAVED_TICKET_GRACE_MS > nowMs;
}

function ticketCard(ticket: FixedLoopReservation, known: boolean, nowMs: number): ActiveRideCard {
  const { run } = ticket;
  const late = didNotLeave(ticket, known, nowMs);
  const aboard = ticket.status === "boarded";
  const link = { kind: "ticket" as const, id: ticket.id, href: `/reservation/${ticket.id}`, riding: aboard };
  if (late && known) return { ...link, heading: "Late", ...didNotLeaveText(run, nowMs) };
  const town = directionTown(run.direction);
  const running = run.status === "boarding" || run.status === "on_route";
  const when =
    run.status === "boarding" ? "boarding now" : run.status === "on_route" ? "on the road" : departureText(run.departureAt, nowMs);
  const getOff =
    ticket.dropoff?.kind === "tell_driver"
      ? "Tell the driver where to get off."
      : `Get off: ${ticket.dropoff?.label ?? ticket.dropoffName}`;
  const now = aboard || running || Date.parse(run.departureAt) - nowMs <= SOON_MS;
  return {
    ...link,
    heading: late ? "Planned" : now ? "Right now" : "Coming up",
    title: aboard ? `You are on the e-jeep to ${town}` : `E-jeep to ${town} · ${when}`,
    detail: aboard ? getOff : `Get on: ${ticket.pickup?.label ?? ticket.pickupName}`,
  };
}

/** Trip, then wait, then the ticket on board, then tickets by departure; last the trips that did not leave. */
export function activeRideCards(input: ActiveRideInput): ActiveRideCard[] {
  const { saved, ticketsKnown, nowMs } = input;
  const rank = (ticket: FixedLoopReservation) => (ticket.status === "boarded" ? 0 : didNotLeave(ticket, ticketsKnown, nowMs) ? 2 : 1);
  const tickets = (input.reservations ?? [])
    .filter((ticket) => isOpenTicket(ticket, saved, nowMs))
    .sort((a, b) => rank(a) - rank(b) || Date.parse(a.run.departureAt) - Date.parse(b.run.departureAt));
  return [
    ...(input.trips ?? []).map((trip) => tripCard(trip, input.driverName)),
    input.wait ? waitCard(input.wait, saved, nowMs) : null,
    ...tickets.map((ticket) => ticketCard(ticket, ticketsKnown, nowMs)),
  ].filter((card): card is ActiveRideCard => card !== null);
}

/** Trips, waits and tickets that are not over yet, by id; undefined while a list has no answer. */
export interface OpenRides {
  trips?: readonly number[];
  waits?: readonly number[];
  tickets?: readonly number[];
}

export function openRides({ trips, wait, reservations }: Pick<ActiveRideInput, "trips" | "wait" | "reservations">): OpenRides {
  return {
    trips: trips?.filter((trip) => trip.status !== "completed" && trip.status !== "cancelled").map((trip) => trip.id),
    waits: wait === undefined ? undefined : wait?.status === "waiting" ? [wait.id] : [],
    tickets: reservations?.filter((ticket) => ticket.status === "confirmed" || ticket.status === "boarded").map((ticket) => ticket.id),
  };
}

/** A ride that was open is not open any more: there may be something to rate. */
export function rideOver(before: OpenRides, now: OpenRides): boolean {
  const gone = (was?: readonly number[], is?: readonly number[]) => !!was && !!is && was.some((id) => !is.includes(id));
  return gone(before.trips, now.trips) || gone(before.tickets, now.tickets);
}

/** A ride is open that was not there before. The first answer of a list says nothing about before. */
export function rideBegan(before: OpenRides, now: OpenRides): boolean {
  const came = (was?: readonly number[], is?: readonly number[]) => !!was && !!is && is.some((id) => !was.includes(id));
  return came(before.trips, now.trips) || came(before.waits, now.waits) || came(before.tickets, now.tickets);
}

/** What useActiveRide needs to know about each of its three lists. */
export interface RideListState {
  data: unknown;
  error: unknown;
  failureReason: unknown;
  errorUpdateCount: number;
}

/**
 * True when the cards show what the phone kept. `failureReason` is set at the
 * first failed try but emptied when the next one starts; `error` stays until
 * an answer comes, so the label does not go on and off every 15 s.
 */
export function ridesSaved(offline: boolean, lists: readonly RideListState[]): boolean {
  const lost = (reason: unknown) => reason != null && isOfflineFailure(reason);
  return offline || lists.some((list) => lost(list.error) || lost(list.failureReason));
}

/** A list never loaded, so an active ride could be missing without a word. */
export function ridesFailed(offline: boolean, lists: readonly RideListState[]): boolean {
  return !offline && lists.some((list) => list.data === undefined && list.errorUpdateCount > 0);
}

/** The line under the cards that fit, or null when nothing is left out. */
export function moreRidesText(hidden: number): string | null {
  return hidden > 0 ? `+${hidden} more` : null;
}
