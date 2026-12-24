/**
 * Offline-aware error messages for actions that send data (accept, arrive,
 * start, complete, check-in, run control, go online...). Plain TypeScript with
 * no React Native imports so it can be unit tested with node:test.
 * `lib/network.ts` keeps the offline flag current.
 */

import { OLDER_SERVER_CHECK_MESSAGE, isOlderServerCheckError } from "./older-server-check";

// The phone has "No signal"; "offline" is only for the driver's shift.
export const OFFLINE_ACTION_MESSAGE = "No signal. Try again when it's back.";
export const NO_SIGNAL_BANNER = "No signal. Showing saved information.";
export const SIGNAL_BACK_BANNER = "Signal is back";

/**
 * Offline when NetInfo says there is no connection or no internet. A null
 * reachability (not yet known) counts as online.
 */
export function isOfflineState(state: {
  isConnected: boolean | null;
  isInternetReachable: boolean | null;
}): boolean {
  return state.isConnected === false || state.isInternetReachable === false;
}

let deviceOffline = false;

export function setDeviceOffline(offline: boolean): void {
  deviceOffline = offline;
}

export function isDeviceOffline(): boolean {
  return deviceOffline;
}

/** True when the error is a failed request rather than a server answer. */
function isNetworkFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  // fetch() rejects with a TypeError when it cannot reach the server; React
  // Native words it "Network request failed".
  return (
    error.name === "TypeError" &&
    /network request failed|failed to fetch|network error/i.test(error.message)
  );
}

/** True when the device is offline or the request never reached the server. */
export function isOfflineFailure(error: unknown): boolean {
  if (isNetworkFailure(error)) return true;
  // While the device is offline, a request that was aborted or timed out
  // also counts. Other errors (permission, GPS, server answers) keep their
  // own message.
  return (
    deviceOffline &&
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

function serverMessage(error: unknown): string | undefined {
  const e = error as {
    response?: { data?: { error?: unknown } };
    data?: { error?: unknown };
    message?: unknown;
  } | null;
  const fromResponse = e?.response?.data?.error ?? e?.data?.error;
  if (typeof fromResponse === "string" && fromResponse) return fromResponse;
  if (typeof e?.message === "string" && e.message) return e.message;
  return undefined;
}

/**
 * The message to show when a send-data action fails. While the device is
 * offline, or when the request itself could not reach the server, this is the
 * friendly offline text; otherwise the server's message, else `fallback`.
 * An older server's SHIFT_CHECK_REQUIRED gets a plain message instead of the
 * server's wording (lib/older-server-check.ts).
 */
export function offlineAwareErrorMessage(
  error: unknown,
  fallback = "Please try again.",
): string {
  if (isOfflineFailure(error)) return OFFLINE_ACTION_MESSAGE;
  if (isOlderServerCheckError(error)) return OLDER_SERVER_CHECK_MESSAGE;
  return serverMessage(error) ?? fallback;
}
