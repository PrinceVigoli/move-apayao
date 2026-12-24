/**
 * Everything the driver apps do differently on a server that is not updated to
 * release 2 yet. An old server is recognised by its own answer, one feature at
 * a time (a missing field, a 404, a 400 on Start), so each feature turns on by
 * itself after the update. All of it is here, so it can be deleted later.
 *
 * `undefined` means the server does not know the field; `null` means it knows
 * there is none.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
import type {
  DriverEtrikeRoute,
  EtrikeStop,
  FixedLoopManifestResponse,
  FixedLoopReservation,
  FixedLoopRun,
  FixedLoopRunLoad,
  PublicServiceMap,
  StartTripBody,
  Trip,
  TripChatMessagesResponse,
} from "@workspace/api-client-react";

type ServerError = { status?: unknown; data?: { code?: unknown; attemptsRemaining?: unknown } | null } | null | undefined;

// --- Start: an old server wants the passenger's 4-digit code -----------------------

export const START_BUSY_MESSAGE = "Try again in a minute.";
export const START_CODE_LOCKED_MESSAGE = "Too many wrong codes. Wait 15 minutes, or call the MOVE office.";

/** The body of a Start. The updated server needs nothing. */
export function startBody(code?: string): StartTripBody {
  return code === undefined ? {} : { pickupCode: code };
}

export type StartRefusal =
  /** Open the code sheet. */
  | { kind: "ask_code" }
  | { kind: "wrong_code"; message: string }
  | { kind: "locked"; message: string }
  /** Too many requests of any kind; says nothing about the code. */
  | { kind: "busy"; message: string }
  /** The trip is no longer waiting to start: read it again. */
  | { kind: "refetch" }
  /** Any other answer or failure: the screen handles it as usual. */
  | { kind: "not_old_server" };

/**
 * Why Start was refused. `sentCode`: the request carried a passenger code. The
 * new server answers 409 when it refuses a Start, never 400, so a 400 is an
 * old server asking for the code.
 */
export function startRefusal(error: unknown, sentCode: boolean): StartRefusal {
  const e = error as ServerError;
  const code = e?.data?.code;
  if (e?.status === 429) {
    return code === "PICKUP_PIN_LOCKED"
      ? { kind: "locked", message: START_CODE_LOCKED_MESSAGE }
      : { kind: "busy", message: START_BUSY_MESSAGE };
  }
  if (e?.status !== 400) return { kind: "not_old_server" };
  if (code === "PICKUP_PIN_INCORRECT") {
    const left = e.data?.attemptsRemaining;
    const next =
      typeof left === "number" ? `${left} ${left === 1 ? "try" : "tries"} left.` : "Ask the passenger again.";
    return { kind: "wrong_code", message: `That code is not right. ${next}` };
  }
  // With a code, the old server says this when the trip is not "arrived".
  return sentCode ? { kind: "refetch" } : { kind: "ask_code" };
}

/** Whether the code box is emptied: not for no signal or "busy", where the code may be right. */
export function clearsTypedCode(refusal: StartRefusal | null): boolean {
  return refusal?.kind === "wrong_code" || refusal?.kind === "locked";
}

// --- Trip and chat fields ------------------------------------------------------------

/** The offer's two distances. An old server knows only the trip's own. */
export function offerLegs(trip: Pick<Trip, "distanceKm" | "pickupLegKm" | "pickupLegApproximate">): {
  pickupKm: number | null;
  approximate: boolean;
  tripKm: number | null;
} {
  return {
    pickupKm: trip.pickupLegKm ?? null,
    approximate: trip.pickupLegApproximate ?? false,
    tripKm: trip.distanceKm ?? null,
  };
}

/**
 * Seconds the driver still has to answer an offer, by the server's own clock,
 * when it answered. Null: an old server, so the phone works it out. (Not in
 * the generated Trip type yet.)
 */
export function serverOfferSeconds(
  trip: Pick<Trip, "matchedAt"> & { offerSecondsLeft?: number | null },
): number | null {
  return typeof trip.offerSecondsLeft === "number" ? trip.offerSecondsLeft : null;
}

/** The passenger is being asked about a higher fare. An old server never asks. */
export function fareWaiting(trip: Pick<Trip, "fareConfirm"> | null | undefined): boolean {
  return trip?.fareConfirm?.status === "pending";
}

/** Camera and gallery buttons: only a server that can take a photo. */
export function chatPhotosAllowed(chat: Pick<TripChatMessagesResponse, "photosAllowed"> | undefined): boolean {
  return chat?.photosAllowed === true;
}

// --- Map lines -------------------------------------------------------------------------

/** The server has no such address yet (GET /map/routes). */
export function isMissingEndpoint(error: unknown): boolean {
  return (error as ServerError)?.status === 404;
}

export interface OlderMapRoads {
  /** In loop order. A stop without a map pin has null for its place. */
  ejeepStops: { name: string; lat: number | null; lon: number | null }[];
  etrikeRoutes: { id: number; polyline: string | null; stops: { name: string; lat: number; lon: number }[] }[];
}

/** What GET /public/service-map can give instead: no e-jeep road, and no distances along a line. */
export function roadsFromServiceMap(map: PublicServiceMap): OlderMapRoads {
  return {
    ejeepStops: map.ejeep?.stops ?? [],
    etrikeRoutes: map.etrikeRoutes.map(({ id, polyline, stops }) => ({ id, polyline, stops })),
  };
}

// --- E-jeep ----------------------------------------------------------------------------

/** 19 seats and 10 standing places. */
const EJEEP_CAPACITY = 29;

type CountedTicket = Pick<
  FixedLoopReservation,
  "status" | "seats" | "standing" | "pickupIndex" | "dropoffIndex"
>;

/**
 * How full the e-jeep is: the server's count, else the same count made from
 * the passenger list.
 */
export function manifestLoad(manifest: {
  run: Pick<FixedLoopRun, "currentStopIndex">;
  reservations: readonly CountedTicket[];
  load?: FixedLoopRunLoad;
}): FixedLoopRunLoad {
  if (manifest.load !== undefined) return manifest.load;
  const now = manifest.run.currentStopIndex;
  const places = (keep: (t: CountedTicket) => boolean) =>
    manifest.reservations.filter(keep).reduce((sum, t) => sum + t.seats.length + t.standing.length, 0);
  const aboard = manifest.reservations.filter((t) => t.status === "boarded");
  const seated = aboard.reduce((sum, t) => sum + t.seats.length, 0);
  const standing = aboard.reduce((sum, t) => sum + t.standing.length, 0);
  const takenNow = places(
    (t) => (t.status === "confirmed" || t.status === "boarded") && t.pickupIndex <= now && now < t.dropoffIndex,
  );
  const placesFree = Math.max(0, EJEEP_CAPACITY - Math.max(seated + standing, takenNow));
  return {
    onBoard: seated + standing,
    seated,
    standing,
    booked: places((t) => t.status === "confirmed"),
    capacity: EJEEP_CAPACITY,
    placesFree,
    full: placesFree === 0,
    carried: places((t) => t.status === "boarded" || t.status === "completed"),
  };
}

export interface EjeepServerRules {
  /**
   * "+ 1" and "− 1" are sent. If not, they stay on this phone, are skipped so
   * they hold back no other tap, and go when the trip ends.
   */
  sendsHops: boolean;
  /** "Hopped on" for a booking works anywhere, not only at its own stop. */
  boardsAnywhere: boolean;
  /** "Arrived" must first open a booking nobody answered: the server refuses to move on. */
  answersBookingsBeforeArriving: boolean;
  /** "End this trip" before the last stop. */
  canEndTrip: boolean;
}

export function ejeepServerRules(manifest: Pick<FixedLoopManifestResponse, "load">): EjeepServerRules {
  const updated = manifest.load !== undefined;
  return {
    sendsHops: updated,
    boardsAnywhere: updated,
    answersBookingsBeforeArriving: !updated,
    canEndTrip: updated,
  };
}

/**
 * An old server answers 409 when a check-in is sent twice. After reading the
 * passenger list again: whether the first one had landed.
 */
export function checkInAlreadyDone(
  action: "board" | "no_show",
  status: FixedLoopReservation["status"] | undefined,
): boolean {
  return action === "board" ? status === "boarded" || status === "completed" : status === "no_show";
}

// --- E-trike ---------------------------------------------------------------------------

/** People waiting at a point on the road. */
export function spotWaitsOf(
  route: Pick<DriverEtrikeRoute, "spotWaits"> | null | undefined,
): NonNullable<DriverEtrikeRoute["spotWaits"]> {
  return route?.spotWaits ?? [];
}

/** Who waits for a stop: at the stop itself, and on the road before it. The total includes both. */
export function waitingAt(stop: Pick<EtrikeStop, "waitingCount" | "spotWaitingCount">): {
  total: number;
  atStop: number;
  onRoad: number;
} {
  const onRoad = stop.spotWaitingCount ?? 0;
  return { total: stop.waitingCount, atStop: Math.max(0, stop.waitingCount - onRoad), onRoad };
}
