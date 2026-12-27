import { getPilotServiceArea } from "./service-area";

/**
 * Place search with Google's "Places API (New)". The older Places web service
 * is closed for projects that never used it: it answers REQUEST_DENIED.
 */
const PLACES = "https://places.googleapis.com/v1";
const TIMEOUT_MS = 5_000;
const MAX_FOUND = 6;
/** Google refuses a larger circle. */
const MAX_RADIUS_M = 50_000;
/** Where to look first when no service area is set: the whole province. */
const APAYAO = { latitude: 18.0187, longitude: 121.1699 };
/** What Google takes as a session token. The apps make their own, see newPlacesSessionToken. */
const SESSION_TOKEN = /^[\w-]{1,36}$/;
/** Address and position only: with the name, which the app has from the list, each answer costs more. */
const SPOT_FIELDS = "location,formattedAddress";
/** English names, and addresses without "Philippines" at the end. */
const LANGUAGE = { languageCode: "en", regionCode: "ph" };

export interface FoundPlace {
  placeId: string;
  primary: string;
  secondary: string;
}

export interface PlaceSpot {
  lat: number;
  lon: number;
  address: string;
}

/** Google gave no usable answer. `status` is its own word for it, like "PERMISSION_DENIED". */
export class PlacesError extends Error {
  constructor(
    readonly status: string,
    detail = "",
  ) {
    super(detail ? `${status}: ${detail}` : status);
    this.name = "PlacesError";
  }
}

interface Text {
  text?: string;
}

async function ask<T>(apiKey: string, path: string, init: { headers?: Record<string, string>; body?: string }): Promise<T> {
  const response = await fetch(`${PLACES}/${path}`, {
    method: init.body ? "POST" : "GET",
    // In the header, not in the address: addresses end up in logs.
    headers: { "X-Goog-Api-Key": apiKey, ...init.headers },
    body: init.body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const answer = (await response.json().catch(() => null)) as (T & { error?: { status?: string; message?: string } }) | null;
  if (!response.ok) {
    throw new PlacesError(answer?.error?.status ?? `HTTP_${response.status}`, answer?.error?.message?.trim().slice(0, 300));
  }
  if (!answer) throw new PlacesError("BAD_ANSWER");
  return answer;
}

function sessionOf(token: string | undefined): { sessionToken?: string } {
  return token && SESSION_TOKEN.test(token) ? { sessionToken: token } : {};
}

/**
 * Where to look: only inside the service area, because a place outside it
 * can't be booked. "Market" would otherwise find one in Manila.
 */
function whereToLook() {
  const area = getPilotServiceArea();
  if (!area.enabled) return { locationBias: { circle: { center: APAYAO, radius: MAX_RADIUS_M } } };
  return {
    locationRestriction: {
      circle: {
        center: { latitude: area.centerLat, longitude: area.centerLon },
        radius: Math.min(MAX_RADIUS_M, area.radiusKm * 1000),
      },
    },
  };
}

/** Places whose name fits the typed text, the best one first. Nothing found is an empty list. */
export async function searchPlaces(apiKey: string, text: string, token: string | undefined): Promise<FoundPlace[]> {
  const answer = await ask<{
    suggestions?: {
      placePrediction?: { placeId?: string; text?: Text; structuredFormat?: { mainText?: Text; secondaryText?: Text } };
    }[];
  }>(apiKey, "places:autocomplete", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ input: text, includedRegionCodes: ["ph"], ...LANGUAGE, ...sessionOf(token), ...whereToLook() }),
  });
  return (answer.suggestions ?? [])
    .flatMap(({ placePrediction: place }) => {
      const primary = place?.structuredFormat?.mainText?.text ?? place?.text?.text;
      if (!place?.placeId || !primary) return [];
      return [{ placeId: place.placeId, primary, secondary: place.structuredFormat?.secondaryText?.text ?? "" }];
    })
    .slice(0, MAX_FOUND);
}

/** Where a place from the list is. */
export async function findPlace(apiKey: string, placeId: string, token: string | undefined): Promise<PlaceSpot> {
  const query = new URLSearchParams({ ...LANGUAGE, ...sessionOf(token) });
  const place = await ask<{ location?: { latitude?: number; longitude?: number }; formattedAddress?: string }>(
    apiKey,
    `places/${encodeURIComponent(placeId)}?${query}`,
    { headers: { "X-Goog-FieldMask": SPOT_FIELDS } },
  );
  const { latitude, longitude } = place.location ?? {};
  if (latitude === undefined || longitude === undefined) throw new PlacesError("NO_LOCATION");
  return { lat: latitude, lon: longitude, address: place.formattedAddress ?? "" };
}
