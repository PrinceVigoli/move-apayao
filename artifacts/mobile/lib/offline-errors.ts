/**
 * Offline-aware error messages for actions that send data (book, cancel,
 * rate...). Plain TypeScript with no React Native imports so it can be unit
 * tested with node:test. `lib/network.ts` keeps the offline flag current.
 */

import { within } from "./session-core";

export const OFFLINE_ACTION_MESSAGE =
  "No signal. Try again when it's back.";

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
let deviceDisconnected = false;

/** `disconnected`: no network at all. Offline is also a network without internet. */
export function setDeviceOffline(offline: boolean, disconnected = offline): void {
  deviceOffline = offline;
  deviceDisconnected = disconnected;
}

export function isDeviceOffline(): boolean {
  return deviceOffline;
}

/**
 * No network at all: a request cannot leave the phone. When the signal just
 * came back or is weak, Android reports no internet, but requests do leave.
 */
export function isDeviceDisconnected(): boolean {
  return deviceDisconnected;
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
  // The server answered: that counts, also while Android sees no internet yet.
  if (typeof (error as { status?: unknown } | null)?.status === "number") return deviceDisconnected;
  return deviceOffline || isNetworkFailure(error);
}

/** The proxy answered, not the server: it went away, for example in a restart. */
function isServerGone(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 502 || status === 504;
}

/** The server did not say yes or no. */
export function gotNoReply(error: unknown): boolean {
  return isOfflineFailure(error) || isServerGone(error);
}

/**
 * The request may have reached the server and no answer came: it may have
 * worked. `wasDisconnected` is isDeviceDisconnected() from just before it was
 * sent. `notSent` comes from tokenForRequest.
 */
export function mayHaveWorked(error: unknown, wasDisconnected: boolean): boolean {
  if (isServerGone(error)) return true;
  return !wasDisconnected && isNetworkFailure(error) && !(error as { notSent?: boolean }).notSent;
}

export const NO_ANSWER_TITLE = "No answer yet";
export const NO_ANSWER_BOOK =
  "The signal may be weak. If your ride is booked, it will show on this screen. If not, tap Book again.";
export const NO_ANSWER_CANCEL =
  "The signal may be weak. If it is cancelled, this screen will show it. If not, try again.";

/** The longest a passenger waits for one answer; React Native has no limit of its own. */
export const ANSWER_TIMEOUT_MS = 20_000;

const LATE = Symbol("late");

/** The answer to a question that may be asked again; none in time counts as no signal. */
export async function answerWithin<T>(work: Promise<T>, ms: number): Promise<T> {
  const answer = await within(work, ms, LATE);
  if (answer === LATE) throw new TypeError("Network request failed");
  return answer as T;
}

function serverMessage(error: unknown): string | undefined {
  const e = error as {
    response?: { data?: { error?: unknown } };
    data?: { error?: unknown };
    message?: unknown;
  } | null;
  const fromResponse = e?.response?.data?.error ?? e?.data?.error;
  // Some routes answer a refused form with the checker's own JSON: not for a passenger either.
  if (typeof fromResponse === "string" && fromResponse && !/^\s*[[{]/.test(fromResponse)) return fromResponse;
  // "HTTP 502 …" is for a developer, not for a passenger.
  if (typeof e?.message === "string" && e.message && !/^HTTP \d{3}\b/.test(e.message)) return e.message;
  return undefined;
}

/**
 * The message to show when a send-data action fails. While the device is
 * offline, or when the request itself could not reach the server, this is the
 * friendly offline text; otherwise the server's message, else `fallback`.
 */
export function offlineAwareErrorMessage(
  error: unknown,
  fallback = "Please try again.",
): string {
  if (isOfflineFailure(error)) return OFFLINE_ACTION_MESSAGE;
  return serverMessage(error) ?? fallback;
}
