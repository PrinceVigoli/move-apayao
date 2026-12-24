/**
 * The session rules that need no phone: what an answer to a token refresh
 * means, when the app may open, and when a reset link counts as sent.
 * Plain TypeScript with no React Native imports, so it can be unit tested
 * with node:test. lib/session.ts holds the tokens and calls these.
 */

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

/** Trades the saved refresh token for a new session. Never throws. */
export async function requestRefresh<S extends SessionTokens>(
  fetchFn: typeof fetch,
  baseUrl: string,
  refreshToken: string,
): Promise<RefreshResult<S>> {
  try {
    const resp = await fetchFn(`${baseUrl}/api/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken }),
    });
    if (resp.status === 401) return { kind: "rejected" };
    if (!resp.ok) return { kind: "unavailable" };
    // A Wi-Fi login page also answers 200, so check what came back.
    const data = (await resp.json()) as S | null;
    if (!data?.accessToken || !data.refreshToken) return { kind: "unavailable" };
    return { kind: "refreshed", session: data };
  } catch {
    return { kind: "unavailable" };
  }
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
  if (!(await deps.load())) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, deps.waitMs ?? START_WAIT_MS);
  });
  await Promise.race([deps.refresh().catch(() => undefined), wait]);
  clearTimeout(timer);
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
