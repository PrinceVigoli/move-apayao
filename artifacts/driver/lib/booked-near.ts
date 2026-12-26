/**
 * The card for booked passengers near the e-jeep: when it opens and closes,
 * and what it says. The driver answers "Hopped on", "Not here" or "Later";
 * "Later" stays on this phone.
 *
 * Pure (no React Native import) so it runs under node:test.
 */
import type { FixedLoopReservation, FixedLoopRun, PassengerMapPin } from "@workspace/api-client-react";
import {
  firstName,
  passengerActions,
  pickupText,
  placesOf,
  seatNames,
  type PassengerAction,
  type SheetBooking,
} from "./ejeep-home";
import { stopPoint } from "./lgu-map";
import type { MapPoint } from "./map-region";
import { distanceM } from "./navigation";

/** The card opens this near... */
const NEAR_M = 80;
/** ...and closes, or forgets "Later", when the e-jeep is further away than this. */
const AWAY_M = 150;
/** A passenger's shared place counts as "now" this long. */
const PIN_FRESH_MS = 45_000;
/** After "+ 1" or "− 1" it does not open for a moment: the next tap there was meant for the same button. */
export const HOP_QUIET_MS = 2_000;

type Pin = Pick<PassengerMapPin, "reservationId" | "lat" | "lon" | "capturedAt" | "hasAvatar" | "avatarVersion">;

export function freshPins<P extends Pick<Pin, "capturedAt">>(pins: readonly P[] | undefined, nowMs: number): P[] {
  return (pins ?? []).filter((pin) => nowMs - Date.parse(pin.capturedAt) <= PIN_FRESH_MS);
}

/** A booking that can be answered now, and how far it is. */
export interface BookedPlace<B extends SheetBooking = FixedLoopReservation> {
  booking: B;
  /** To the nearest of the passenger's phone and the booked place; null: not known at the moment. */
  m: number | null;
  /** The e-jeep is at the place they booked. Near their phone only, they may be on board already. */
  atPlace: boolean;
  /** The passenger's own phone is this near, not only the place they booked. */
  isLive: boolean;
  actions: PassengerAction[];
}

export const metres = (a: MapPoint, b: MapPoint) =>
  distanceM({ lat: a.latitude, lon: a.longitude }, { lat: b.latitude, lon: b.longitude });

/** Near enough for the card to open by itself. */
export const isNear = (m: number | null): boolean => m !== null && m <= NEAR_M;

/** Where they booked: the point on the road, else the stop. Null: it has no map pin. */
export const bookedPoint = (
  booking: Pick<SheetBooking, "pickup" | "pickupIndex">,
  stops: FixedLoopRun["stops"],
): MapPoint | null =>
  stopPoint((booking.pickup?.kind === "spot" ? booking.pickup : stops[booking.pickupIndex]) ?? {});

export function bookedPlaces<B extends SheetBooking>(i: {
  run: Pick<FixedLoopRun, "status" | "currentStopIndex" | "stops">;
  reservations: readonly B[];
  me: MapPoint | null;
  /** From `freshPins`. */
  pins: readonly Pin[];
  /** null: the trip's list was never loaded. */
  rules: { boardsAnywhere: boolean } | null;
}): BookedPlace<B>[] {
  const { run, me } = i;
  return i.reservations.flatMap((booking) => {
    const actions = booking.status === "confirmed" ? passengerActions(run, booking, i.rules) : [];
    if (actions.length === 0) return [];
    const onRoad = booking.pickup?.kind === "spot";
    const booked = bookedPoint(booking, run.stops);
    const pin = i.pins.find((other) => other.reservationId === booking.id);
    const phone = pin ? stopPoint(pin) : null;
    const toPhone = me && phone ? metres(me, phone) : null;
    const toBooked = me && booked ? metres(me, booked) : null;
    const known = [toPhone, toBooked].filter((m) => m !== null);
    // Without a distance, only the stop the e-jeep is at says "here".
    const atStop = toBooked === null && !onRoad && booking.pickupIndex === run.currentStopIndex;
    const m = atStop ? 0 : known.length > 0 ? Math.min(...known) : booked ? null : Infinity;
    return { booking, m, atPlace: atStop || isNear(toBooked), isLive: isNear(toPhone), actions };
  });
}

/** Booking numbers. */
export interface CardState {
  /** Opened by itself. */
  open: readonly number[];
  /** "Later". */
  later: readonly number[];
  /** Opened by the driver: at any distance. */
  asked: readonly number[];
}

export const CLOSED_CARD: CardState = { open: [], later: [], asked: [] };

const without = (ids: readonly number[], gone: readonly number[]) => ids.filter((id) => !gone.includes(id));

/** The next state for where the e-jeep is now; the same object when nothing changed. `quiet`: a hop was just tapped. */
export function cardStep(state: CardState, places: readonly BookedPlace<SheetBooking>[], quiet: boolean): CardState {
  const away = places.filter(({ m }) => m !== null && m > AWAY_M).map(({ booking }) => booking.id);
  const opening = quiet
    ? []
    : places
        .filter(({ m, booking: { id } }) => isNear(m) && !state.open.includes(id) && !state.later.includes(id))
        .map(({ booking }) => booking.id);
  const changed = opening.length > 0 || [...state.open, ...state.later].some((id) => away.includes(id));
  return changed
    ? { open: [...without(state.open, away), ...opening], later: without(state.later, away), asked: state.asked }
    : state;
}

/** "Later" on the card. */
export const closeForLater = (state: CardState, ids: readonly number[]): CardState => ({
  open: without(state.open, ids),
  later: [...without(state.later, ids), ...ids],
  asked: without(state.asked, ids),
});

/** The driver opens the card from "Next" or the map. */
export const askFor = (state: CardState, ids: readonly number[]): CardState => ({
  ...state,
  later: without(state.later, ids),
  asked: [...without(state.asked, ids), ...ids],
});

export const cardShown = <B extends SheetBooking>(state: CardState, places: readonly BookedPlace<B>[]): BookedPlace<B>[] =>
  places.filter(({ booking: { id } }) => state.open.includes(id) || state.asked.includes(id));

/** "is here" only when the passenger's own phone is here. */
export function cardTitle(shown: readonly BookedPlace<SheetBooking>[]): string {
  const near = shown.every(({ m }) => isNear(m));
  const people = shown.reduce((sum, { booking }) => sum + placesOf(booking), 0);
  if (shown.length !== 1) return `${people} booked passengers${near ? " here" : ""}`;
  const [{ booking, isLive }] = shown;
  const name = firstName(booking.passengerName);
  const title = isLive ? `${name} is here` : near ? `${name} booked here` : name;
  return people > 1 ? `${title} · ${people} people` : title;
}

/** "Between stops 3 and 4 · Seat 07" */
export const cardWhere = (booking: SheetBooking, stops: FixedLoopRun["stops"]): string =>
  [pickupText(booking, stops), seatNames(booking)].filter(Boolean).join(" · ");

export interface MapPerson {
  id: string;
  coordinate: MapPoint;
  label: string;
  reservationId: number;
  avatarVersion?: string;
  isLive: boolean;
}

/**
 * Who waits, for the map: where their phone is if they share it, else the point
 * they booked on the road. Bookings at a stop are the number on its pin.
 */
export function bookedPeople(reservations: readonly SheetBooking[], pins: readonly Pin[]): MapPerson[] {
  return reservations.flatMap((booking) => {
    if (booking.status !== "confirmed") return [];
    const pin = pins.find((other) => other.reservationId === booking.id);
    const coordinate = stopPoint(pin ?? (booking.pickup?.kind === "spot" ? booking.pickup : {}));
    if (!coordinate) return [];
    return {
      id: String(booking.id),
      coordinate,
      label: firstName(booking.passengerName),
      reservationId: booking.id,
      avatarVersion: pin?.hasAvatar ? pin.avatarVersion : undefined,
      isLive: !!pin,
    };
  });
}
