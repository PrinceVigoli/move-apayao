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
import { minutesLeft } from "./etrike-wait";
import { isOfflineFailure } from "./offline-errors";
import { cleanAddress } from "./place-label";

export const ACTIVE_RIDE_POLL_MS = 15_000;
/** A ticket is "Right now" from this long before departure. */
const SOON_MS = 60 * 60_000;
/** Without signal, a saved ticket goes this long after the planned arrival. */
const SAVED_TICKET_GRACE_MS = 60 * 60_000;

export interface ActiveRideCard {
  kind: "trip" | "wait" | "ticket";
  id: number;
  heading: "Right now" | "Coming up";
  title: string;
  detail: string;
  href: string;
}

export interface ActiveRideInput {
  trips?: readonly Trip[];
  /** The driver of the accepted trip. Ignored until a driver has accepted. */
  driverName?: string | null;
  wait?: EtrikeWait | null;
  reservations?: readonly FixedLoopReservation[];
  /** No answer from the server: this is what the phone saved. */
  saved: boolean;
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
  });
  // An offer is out: no driver has accepted, so none is named.
  if (trip.status === "matched" || (trip.status === "requested" && trip.offerPending)) {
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
  const left = `${minutesLeft(wait.expiresAt, nowMs)} min left`;
  return {
    kind: "wait",
    id: wait.id,
    heading: "Right now",
    title: "You are waiting for an e-trike",
    detail: wait.spot ? `${wait.spot.label} · ${left}` : left,
    href: `/etrike/${wait.routeId}`,
  };
}

function departureText(departureAt: string, nowMs: number): string {
  const time = formatManilaTime(departureAt);
  const today = getManilaDate(new Date(nowMs));
  const date = getManilaDate(new Date(departureAt));
  if (date === today) return time;
  return `${date === manilaDatePlus(today, 1) ? "Tomorrow" : formatManilaDay(date)}, ${time}`;
}

/** Still ahead or running. The old server sends every ticket, so filter here too. */
function isOpenTicket(ticket: FixedLoopReservation, saved: boolean, nowMs: number): boolean {
  if (ticket.status !== "confirmed" && ticket.status !== "boarded") return false;
  if (ticket.run.status === "completed" || ticket.run.status === "cancelled") return false;
  return !saved || Date.parse(ticket.run.arrivalAt) + SAVED_TICKET_GRACE_MS > nowMs;
}

function ticketCard(ticket: FixedLoopReservation, nowMs: number): ActiveRideCard {
  const { run } = ticket;
  const town = directionTown(run.direction);
  const aboard = ticket.status === "boarded";
  const running = run.status === "boarding" || run.status === "on_route";
  const when =
    run.status === "boarding" ? "boarding now" : run.status === "on_route" ? "on the road" : departureText(run.departureAt, nowMs);
  const getOff =
    ticket.dropoff?.kind === "tell_driver"
      ? "Tell the driver where to get off."
      : `Get off: ${ticket.dropoff?.label ?? ticket.dropoffName}`;
  return {
    kind: "ticket",
    id: ticket.id,
    heading: aboard || running || Date.parse(run.departureAt) - nowMs <= SOON_MS ? "Right now" : "Coming up",
    title: aboard ? `You are on the e-jeep to ${town}` : `E-jeep to ${town} · ${when}`,
    detail: aboard ? getOff : `Get on: ${ticket.pickup?.label ?? ticket.pickupName}`,
    href: `/reservation/${ticket.id}`,
  };
}

/** Trip, then wait, then the ticket on board, then tickets by departure. */
export function activeRideCards(input: ActiveRideInput): ActiveRideCard[] {
  const { saved, nowMs } = input;
  const boardedFirst = (ticket: FixedLoopReservation) => (ticket.status === "boarded" ? 0 : 1);
  const tickets = (input.reservations ?? [])
    .filter((ticket) => isOpenTicket(ticket, saved, nowMs))
    .sort(
      (a, b) =>
        boardedFirst(a) - boardedFirst(b) || Date.parse(a.run.departureAt) - Date.parse(b.run.departureAt),
    );
  return [
    ...(input.trips ?? []).map((trip) => tripCard(trip, input.driverName)),
    input.wait ? waitCard(input.wait, saved, nowMs) : null,
    ...tickets.map((ticket) => ticketCard(ticket, nowMs)),
  ].filter((card): card is ActiveRideCard => card !== null);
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
