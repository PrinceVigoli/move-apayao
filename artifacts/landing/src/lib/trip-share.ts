/**
 * Pure helpers for the public live trip page (`/t/<token>`).
 *
 * No React, no DOM, no logging: the share token is a bearer credential, so
 * nothing in here may print it or send it anywhere except the API request.
 */

export const POLL_INTERVAL_MS = 10_000;
export const MAX_POLL_INTERVAL_MS = 60_000;
/** Part 21: a position older than this shows the weak-signal warning. */
export const LOCATION_DELAYED_AFTER_SECONDS = 120;
export const ENDED_COPY = "This trip link has ended.";
export const DELAYED_COPY =
  "Location may be delayed — weak signal on the road.";

export type ShareStatus =
  | "finding_driver"
  | "on_the_way"
  | "arrived"
  | "on_trip"
  | "completed"
  | "cancelled";

export type SharePlace = {
  label: string | null;
  lat: number | null;
  lon: number | null;
};

export type PublicTripShare = {
  status: ShareStatus;
  statusText: string;
  ended: boolean;
  passengerFirstName: string | null;
  driver: {
    name: string | null;
    vehicleClass: "etrike" | "ctrike" | null;
    vehicleClassLabel: string | null;
    plate: string | null;
  } | null;
  pickup: SharePlace;
  dropoff: SharePlace;
  vehicle: {
    lat: number;
    lon: number;
    heading: number | null;
    /** null: the server does not know how old the position is. */
    ageSeconds: number | null;
  } | null;
  updatedAt: string | null;
};

const STATUSES: readonly ShareStatus[] = [
  "finding_driver",
  "on_the_way",
  "arrived",
  "on_trip",
  "completed",
  "cancelled",
];

const STATUS_FALLBACK_TEXT: Record<ShareStatus, string> = {
  finding_driver: "Finding a driver",
  on_the_way: "Driver on the way",
  arrived: "Driver has arrived",
  on_trip: "On the trip",
  completed: "Trip completed",
  cancelled: "Trip cancelled",
};

/** A share token is 32 random bytes as unpadded base64url: 43 characters. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Returns the token for `/t/<token>` (trailing slash allowed), else null. */
export function parseShareToken(pathname: string): string | null {
  const match = /^\/t\/([^/]+)\/?$/.exec(pathname);
  if (!match) return null;
  const candidate = match[1]!;
  return TOKEN_PATTERN.test(candidate) ? candidate : null;
}

/** The visible URL once the token has been moved out of the address bar. */
export const SHARE_PLACEHOLDER_PATH = "/t/live";
export const TOKEN_STORAGE_KEY = "move.tripShare.token";

export type TokenStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

export type ResolvedShareToken = {
  token: string | null;
  /** True when the token came from the path and must be saved to storage. */
  persist: boolean;
  /** When set, replace the visible URL with this path before anything loads. */
  cleanPath: string | null;
};

/**
 * Work out the token for this page load. `/t/<token>` yields the token plus a
 * request to store it and swap the URL for `/t/live`, so no token sits in
 * `location.href` while third-party scripts (Google Maps) load. A reload of
 * `/t/live` reads it back from the tab's sessionStorage; if it is gone the
 * page shows the ended state.
 */
export function resolveShareToken(
  pathname: string,
  storage: TokenStorage | null,
): ResolvedShareToken {
  const fromPath = parseShareToken(pathname);
  if (fromPath) {
    return { token: fromPath, persist: true, cleanPath: SHARE_PLACEHOLDER_PATH };
  }
  if (pathname.replace(/\/+$/, "") === SHARE_PLACEHOLDER_PATH) {
    let stored: string | null = null;
    try {
      stored = storage?.getItem(TOKEN_STORAGE_KEY) ?? null;
    } catch {
      stored = null;
    }
    const valid = stored && TOKEN_PATTERN.test(stored) ? stored : null;
    return { token: valid, persist: false, cleanPath: null };
  }
  return { token: null, persist: false, cleanPath: null };
}

/** True for `/t` and anything under `/t/`: analytics must skip these. */
export function isTripSharePath(pathname: string): boolean {
  return pathname === "/t" || pathname.startsWith("/t/");
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parsePlace(value: unknown): SharePlace {
  const raw = (value ?? {}) as Record<string, unknown>;
  return {
    label: asString(raw.label),
    lat: asNumber(raw.lat),
    lon: asNumber(raw.lon),
  };
}

/**
 * Narrow an untrusted JSON body to PublicTripShare. Returns null when the
 * required fields are missing or have the wrong type, which the page treats as
 * a (retryable) error rather than showing half a trip.
 */
export function parsePublicTripShare(body: unknown): PublicTripShare | null {
  if (typeof body !== "object" || body === null) return null;
  const raw = body as Record<string, unknown>;
  const status = raw.status;
  if (typeof status !== "string" || !STATUSES.includes(status as ShareStatus))
    return null;
  const safeStatus = status as ShareStatus;

  let driver: PublicTripShare["driver"] = null;
  if (typeof raw.driver === "object" && raw.driver !== null) {
    const d = raw.driver as Record<string, unknown>;
    driver = {
      name: asString(d.name),
      vehicleClass:
        d.vehicleClass === "etrike" || d.vehicleClass === "ctrike"
          ? d.vehicleClass
          : null,
      vehicleClassLabel: asString(d.vehicleClassLabel),
      plate: asString(d.plate),
    };
  }

  let vehicle: PublicTripShare["vehicle"] = null;
  if (typeof raw.vehicle === "object" && raw.vehicle !== null) {
    const v = raw.vehicle as Record<string, unknown>;
    const lat = asNumber(v.lat);
    const lon = asNumber(v.lon);
    const ageSeconds = asNumber(v.ageSeconds);
    if (lat !== null && lon !== null) {
      vehicle = { lat, lon, heading: asNumber(v.heading), ageSeconds };
    }
  }

  return {
    status: safeStatus,
    statusText: asString(raw.statusText) || STATUS_FALLBACK_TEXT[safeStatus],
    // A finished status always ends the page, whatever `ended` says.
    ended:
      raw.ended === true ||
      safeStatus === "completed" ||
      safeStatus === "cancelled",
    passengerFirstName: asString(raw.passengerFirstName),
    driver,
    pickup: parsePlace(raw.pickup),
    dropoff: parsePlace(raw.dropoff),
    // The server omits the vehicle after the trip ends; never show it then.
    vehicle:
      safeStatus === "completed" || safeStatus === "cancelled"
        ? null
        : vehicle,
    updatedAt: asString(raw.updatedAt),
  };
}

/** What one poll produced. */
export type PollOutcome =
  | { kind: "ok"; data: PublicTripShare }
  | { kind: "gone" } // 404: unknown, expired, revoked or malformed
  | { kind: "error" }; // network failure, 429, 5xx, bad body

export type PageState = {
  phase: "loading" | "live" | "ended" | "gone" | "error";
  data: PublicTripShare | null;
  /** Wall-clock ms when `data` arrived; ages are measured from here. */
  receivedAt: number | null;
  /** Consecutive failed polls since the last good one. */
  failures: number;
};

export const INITIAL_STATE: PageState = {
  phase: "loading",
  data: null,
  receivedAt: null,
  failures: 0,
};

/** The state a token that can never be valid starts in (no request made). */
export const GONE_STATE: PageState = {
  phase: "gone",
  data: null,
  receivedAt: null,
  failures: 0,
};

export function nextState(
  prev: PageState,
  outcome: PollOutcome,
  now: number,
): PageState {
  switch (outcome.kind) {
    case "ok":
      return {
        phase: outcome.data.ended ? "ended" : "live",
        data: outcome.data,
        receivedAt: now,
        failures: 0,
      };
    case "gone":
      // Drop the last position: the link is dead, so show nothing about it.
      return { phase: "gone", data: null, receivedAt: null, failures: 0 };
    case "error":
      // Keep what we already know on screen. With nothing to show, retry
      // once automatically, then surface the error and its retry button.
      return {
        phase: prev.data
          ? prev.phase
          : prev.failures + 1 <= FIRST_LOAD_AUTO_RETRIES
            ? "loading"
            : "error",
        data: prev.data,
        receivedAt: prev.receivedAt,
        failures: prev.failures + 1,
      };
  }
}

/** Polling stops in the ended, gone and (data-less) error states. */
export function shouldPoll(state: PageState): boolean {
  return state.phase === "loading" || state.phase === "live";
}

export const FIRST_LOAD_AUTO_RETRIES = 1;
export const FIRST_LOAD_RETRY_DELAY_MS = 3_000;

/** Delay before the next poll: quick for the first-load retry, else backoff. */
export function nextPollDelayMs(state: PageState): number {
  return state.data ? pollDelayMs(state.failures) : FIRST_LOAD_RETRY_DELAY_MS;
}

/** 10 s, doubling per consecutive failure, capped at 60 s. */
export function pollDelayMs(failures: number): number {
  const exponent = Math.min(Math.max(failures, 0), 6);
  return Math.min(POLL_INTERVAL_MS * 2 ** exponent, MAX_POLL_INTERVAL_MS);
}

/** Age of the position now: the server's age plus time since it arrived. */
export function vehicleAgeSeconds(
  ageAtReceipt: number,
  receivedAt: number,
  now: number,
): number {
  const elapsed = Math.max(0, Math.floor((now - receivedAt) / 1000));
  return Math.max(0, Math.floor(ageAtReceipt)) + elapsed;
}

/** An unknown age (null) counts as delayed: we cannot vouch for the fix. */
export function isLocationDelayed(ageSeconds: number | null): boolean {
  return ageSeconds === null || ageSeconds > LOCATION_DELAYED_AFTER_SECONDS;
}

/** Age now, or null when the server did not know the age at receipt. */
export function currentVehicleAge(
  ageAtReceipt: number | null,
  receivedAt: number,
  now: number,
): number | null {
  return ageAtReceipt === null
    ? null
    : vehicleAgeSeconds(ageAtReceipt, receivedAt, now);
}

/** "Updated 12 s ago", or minutes once past a minute. */
export function formatUpdatedAgo(ageSeconds: number): string {
  const seconds = Math.max(0, Math.floor(ageSeconds));
  if (seconds < 60) return `Updated ${seconds} s ago`;
  return `Updated ${Math.floor(seconds / 60)} min ago`;
}

/** Clock time in Manila (Asia/Manila), e.g. "3:42 PM". Empty if unparseable. */
export function formatManilaTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })
    .format(date)
    .replace(/ /g, " ");
}

export function googleMapsUrl(lat: number, lon: number): string {
  return `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;
}

/** "18.25000, 121.15000" for the text location note. */
export function formatCoordinates(lat: number, lon: number): string {
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

/** "E-trike", as in the apps: the server's label is "E-Trike", the word of its reports. */
export function vehicleWord(
  driver: NonNullable<PublicTripShare["driver"]>,
): string {
  if (driver.vehicleClass === "etrike") return "E-trike";
  if (driver.vehicleClass === "ctrike") return "C-trike";
  return driver.vehicleClassLabel ?? "Trike";
}

/** "<First> is riding with MOVE Apayao", with a neutral fallback. */
export function headline(firstName: string | null): string {
  const name = firstName?.trim();
  return name
    ? `${name} is riding with MOVE Apayao`
    : "A passenger is riding with MOVE Apayao";
}

/**
 * Text for the screen-reader live region. It depends only on the status and
 * the delayed flag, so it changes when the trip changes, not on every poll.
 */
export function announcement(
  data: PublicTripShare | null,
  delayed: boolean,
): string {
  if (!data) return "";
  return delayed ? `${data.statusText}. ${DELAYED_COPY}` : data.statusText;
}
