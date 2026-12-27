/**
 * What the app does while the server is older than the app. Every such
 * fallback lives in this one file, so it can be deleted later. Pure but for
 * the calls themselves, so it is unit tested with node:test.
 */
import {
  getMapRoutes,
  getPublicServiceMap,
  type FixedLoopReservation,
  type FixedLoopRun,
  type MapRoutesResponse,
  type PublicServiceMap,
  type RateTripBody,
  type Trip,
  type TripChatMessagesResponse,
} from "@workspace/api-client-react";

/** An old server has no live map: ask again after this long. */
export const OLD_SERVER_RETRY_MS = 10 * 60_000;
/** The `version` of routes made from the public service map. */
export const OLD_SERVER_ROUTES = "old-server";

/**
 * An offer is out and no driver has accepted. An old server says `matched` to
 * the passenger, and then also sends the driver who was only asked.
 */
export function offerOut(trip: Pick<Trip, "status" | "offerPending">): boolean {
  return trip.status === "matched" || (trip.status === "requested" && trip.offerPending === true);
}

/** Drivers on an old server still need the 4-digit code; the new one always sends null. */
export function oldServerCodeText(trip: Pick<Trip, "status" | "pickupCode">): string | null {
  if (trip.pickupCode == null || !["accepted", "arrived"].includes(trip.status)) return null;
  return `Code for your driver: ${trip.pickupCode}`;
}

/** Camera and gallery buttons: only a server that said it takes photos. */
export function chatPhotosAllowed(chat: Pick<TripChatMessagesResponse, "photosAllowed"> | undefined): boolean {
  return chat?.photosAllowed === true;
}

/**
 * Booking a place on the road, on a running trip or with "I'll tell the
 * driver". An old server does not say `pickupOpen` and only books seats by stop.
 */
export function pickupsOpen(run: Pick<FixedLoopRun, "pickupOpen">): boolean {
  return run.pickupOpen === true;
}

/** An old server does not say `canCancel`: there it closes when the trip leaves. */
export function ticketCancellable(
  ticket: Pick<FixedLoopReservation, "status" | "canCancel"> & { run: Pick<FixedLoopRun, "bookingOpen"> },
): boolean {
  return ticket.status === "confirmed" && (ticket.canCancel ?? ticket.run.bookingOpen);
}

/** `fallback` when the server does not know the address (404); any other failure is thrown. */
export async function orOldServer<T, F>(
  ask: () => Promise<T>,
  fallback: () => F | Promise<F>,
): Promise<T | F> {
  try {
    return await ask();
  } catch (error) {
    if ((error as { status?: unknown } | null)?.status !== 404) throw error;
    return fallback();
  }
}

/** The words for a driver that an old server knows. With any other word it refuses the rating. */
const OLD_RATING_WORDS = ["Safe driving", "Polite", "Clean vehicle", "Easy pickup", "Good route", "Unsafe driving"];

/**
 * A rating that is refused goes once more without the words an old server does
 * not know. They stand before the comment then, so that they are not lost and
 * nobody is kept on the rating page.
 */
export async function orOldRatingWords<T>(
  rating: RateTripBody,
  send: (rating: RateTripBody) => Promise<T>,
): Promise<T> {
  try {
    return await send(rating);
  } catch (error) {
    const tags = rating.tags ?? [];
    const unknown = tags.filter((word) => !OLD_RATING_WORDS.includes(word));
    if ((error as { status?: unknown } | null)?.status !== 400 || !unknown.length) throw error;
    const comment = [unknown.join(", "), rating.comment].filter(Boolean).join(". ");
    return send({
      ...rating,
      tags: tags.filter((word) => !unknown.includes(word)),
      comment: comment.length <= 500 ? comment : rating.comment,
    });
  }
}

/**
 * Whether to ask for the live map now. `answer` is null after a 404,
 * undefined before the first answer.
 */
export function askLiveAgain(answer: unknown, answeredAt: number, nowMs: number): boolean {
  if (answer !== null) return true;
  const age = nowMs - answeredAt;
  return age < 0 || age >= OLD_SERVER_RETRY_MS;
}

/** The lines and stops for the maps, from an old server too. */
export function askMapRoutes(signal?: AbortSignal): Promise<MapRoutesResponse> {
  return orOldServer(
    () => getMapRoutes({ signal }),
    async () => routesFromServiceMap(await getPublicServiceMap({ signal })),
  );
}

/**
 * The public service map in the shape of the new answer. It does not say
 * where the stops are along a line, so buildRouteLine gives "no line" and
 * nothing can be picked on the road. Its e-jeep stops are both directions in
 * one list, and it has no fares: 0 here means unknown.
 */
export function routesFromServiceMap(map: PublicServiceMap): MapRoutesResponse {
  return {
    version: OLD_SERVER_ROUTES,
    hopRadiusM: 100,
    attribution: "© OpenStreetMap contributors",
    ejeep: map.ejeep && {
      serviceId: 0,
      name: map.ejeep.name,
      unitLabel: "",
      directions: [
        {
          direction: "to_asc",
          stops: map.ejeep.stops.map((stop, i) => ({ key: `stop-${i + 1}`, ...stop })),
          line: null,
          noLineReason: "not_ready",
        },
      ],
    },
    etrikeRoutes: map.etrikeRoutes.map((route) => ({
      id: route.id,
      name: route.name,
      fare: 0,
      municipality: null,
      stopsVersion: 0,
      stops: route.stops.map((stop, i) => ({
        id: i + 1,
        sequence: i + 1,
        isEnd: false,
        directionLabel: "",
        ...stop,
      })),
      line: route.polyline
        ? { polyline: route.polyline, lengthM: 0, stopMeasuresM: [], stopPinned: [] }
        : null,
    })),
  };
}
