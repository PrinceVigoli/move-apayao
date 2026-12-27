/**
 * The session rules that need no phone: what an answer to a token refresh
 * means, when the app may open, and when a reset link counts as sent.
 * Plain TypeScript with no React Native imports, so it can be unit tested
 * with node:test. lib/session.ts holds the tokens and calls these.
 */

import type { BackgroundFetch } from "@workspace/api-client-react";

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export type RefreshResult<S extends SessionTokens> =
  | { kind: "refreshed"; session: S }
  /** The server said the session is dead: the only reason to sign out. */
  | { kind: "rejected" }
  /** No signal, or no usable answer: keep the saved session. */
  | { kind: "unavailable" };

/** A Wi-Fi login page also answers 200, so check what came back. */
export function isSession(data: unknown): data is SessionTokens {
  const s = data as Partial<SessionTokens> | null | undefined;
  return !!s && typeof s === "object" && !!s.accessToken && !!s.refreshToken;
}

/** `work`, or `late` when it takes longer than `ms`. */
export async function within<T, L>(work: Promise<T>, ms: number, late: L): Promise<T | L> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = new Promise<L>((resolve) => {
    timer = setTimeout(() => resolve(late), ms);
  });
  try {
    return await Promise.race([work, wait]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The longest a refresh may take. React Native has no limit of its own, and
 * every request waits for the refresh, so a dead connection would block the
 * whole app. When its answer was lost, the server accepts the same token again
 * for an hour; after that it ends the session.
 */
export const REFRESH_TIMEOUT_MS = 15_000;

/** Trades the saved refresh token for a new session. Never throws. */
export async function requestRefresh<S extends SessionTokens>(
  fetchFn: BackgroundFetch,
  baseUrl: string,
  refreshToken: string,
  timeoutMs = REFRESH_TIMEOUT_MS,
): Promise<RefreshResult<S>> {
  const abort = new AbortController();
  const ask = async (): Promise<RefreshResult<S>> => {
    try {
      const resp = await fetchFn(`${baseUrl}/api/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken }),
        signal: abort.signal,
        timeoutMs,
      });
      if (resp.status === 401) return { kind: "rejected" };
      if (!resp.ok) return { kind: "unavailable" };
      const data: unknown = await resp.json();
      return isSession(data) ? { kind: "refreshed", session: data as S } : { kind: "unavailable" };
    } catch {
      return { kind: "unavailable" };
    }
  };
  const result = await within(ask(), timeoutMs, null);
  if (result) return result;
  abort.abort();
  return { kind: "unavailable" };
}

/**
 * Refreshes the stored session and returns the new access token, or null when
 * there is none. Only a 401 clears the session: any other failure keeps it, so
 * nobody is signed out because they walked into a dead zone.
 */
export async function refreshSession<S extends SessionTokens>(deps: {
  fetchFn: BackgroundFetch;
  baseUrl: string;
  currentToken: () => string | null;
  save: (session: S) => Promise<void>;
  clear: () => Promise<void>;
}): Promise<string | null> {
  const asked = deps.currentToken();
  if (!asked) return null;
  const result = await requestRefresh<S>(deps.fetchFn, deps.baseUrl, asked);
  // Signed out, or signed in again, while the answer was on its way: it
  // belongs to a session this phone no longer has.
  if (deps.currentToken() !== asked) return null;
  try {
    if (result.kind === "rejected") await deps.clear();
    if (result.kind !== "refreshed") return null;
    await deps.save(result.session);
    return result.session.accessToken;
  } catch {
    return null;
  }
}

/**
 * The token for an API call. Signed in but no token means the refresh got no
 * answer. That must fail like a lost connection, so screens say "No signal":
 * a call without a token would come back as a 401. `notSent`: the call itself
 * never left the phone (see mayHaveWorked).
 */
export async function tokenForRequest(
  getToken: () => Promise<string | null>,
  hasSession: () => boolean,
): Promise<string | null> {
  const token = await getToken();
  if (!token && hasSession()) throw Object.assign(new TypeError("Network request failed"), { notSent: true });
  return token;
}

/** The longest the app waits for a token before it opens with saved data. */
export const START_WAIT_MS = 5000;

/**
 * Opens the app: true = signed in. A saved session stays signed in unless the
 * server rejects it. An answer that comes after the wait still counts:
 * onSessionChange signs the passenger out then.
 */
export async function startSession(deps: {
  load: () => Promise<boolean>;
  refresh: () => Promise<unknown>;
  hasSession: () => boolean;
  waitMs?: number;
}): Promise<boolean> {
  // A phone that cannot read its storage must still open.
  if (!(await deps.load().catch(() => deps.hasSession()))) return false;
  await within(deps.refresh().catch(() => undefined), deps.waitMs ?? START_WAIT_MS, undefined);
  return deps.hasSession();
}

export const RESET_FAILED_MESSAGE = "Could not request a reset link. Please try again.";

/** Asks for a reset link. Returns the server's words on a 200 only, else throws. */
export async function requestPasswordReset(
  fetchFn: typeof fetch,
  baseUrl: string,
  email: string,
): Promise<string> {
  const resp = await fetchFn(`${baseUrl}/api/auth/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  const data = (await resp.json().catch(() => null)) as { message?: unknown; error?: unknown } | null;
  if (resp.status === 200 && typeof data?.message === "string" && data.message) return data.message;
  throw new Error(typeof data?.error === "string" && data.error ? data.error : RESET_FAILED_MESSAGE);
}
