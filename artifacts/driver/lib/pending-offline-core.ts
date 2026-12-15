/**
 * Going offline is local-first: the app stops broadcasting at once, and the
 * server is told `isAvailable: false` afterwards, retried until it is heard.
 * This module is that "tell the server later" half. Pure TypeScript with no
 * React Native imports, so it runs under node:test.
 *
 * The pending send is stored (so it survives an app restart) and tagged with
 * the signed-in user, so it is never sent for a different account. If the
 * server never hears it, it self-heals anyway: a driver whose location goes
 * stale drops out of dispatch after 3 minutes.
 */

export const PENDING_OFFLINE_KEY = "moveapayao.pendingOffline";

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

interface PendingMark {
  ownerId: string;
  markedAt: string;
}

function parseMark(raw: string | null): PendingMark | null {
  if (!raw) return null;
  try {
    const mark = JSON.parse(raw) as Partial<PendingMark> | null;
    return mark && typeof mark.ownerId === "string" && mark.ownerId ? (mark as PendingMark) : null;
  } catch {
    return null;
  }
}

/**
 * True when sending again later could succeed: no answer at all (no signal),
 * 401 (the session refreshes, or the same driver signs in again), 408, 429
 * and 5xx. Any other server answer will never change, so it is not retried.
 */
export function isRetryableOfflineError(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status !== "number") return true;
  return status === 401 || status === 408 || status === 429 || status >= 500;
}

/** Delay before retry number `attempt` (0-based): 2 s doubling, capped at 60 s. */
export function offlineRetryDelayMs(attempt: number): number {
  return Math.min(60_000, 2_000 * 2 ** Math.max(0, attempt));
}

export function createPendingOffline({
  storage,
  getOwnerId,
  send,
}: {
  storage: KeyValueStorage;
  getOwnerId: () => Promise<string | null>;
  /** Sends `isAvailable: false`; rejects when the server did not accept it. */
  send: () => Promise<void>;
}) {
  let inFlight: Promise<boolean> | null = null;

  async function attempt(): Promise<boolean> {
    const raw = await storage.getItem(PENDING_OFFLINE_KEY);
    const mark = parseMark(raw);
    if (!mark) {
      if (raw) await storage.removeItem(PENDING_OFFLINE_KEY);
      return true;
    }
    // Signed out on purpose (the server's logout already takes the driver out
    // of the pool) or another account signed in: never send it for them.
    if ((await getOwnerId()) !== mark.ownerId) {
      await storage.removeItem(PENDING_OFFLINE_KEY);
      return true;
    }
    try {
      await send();
    } catch (error) {
      if (isRetryableOfflineError(error)) return false;
      // A refusal (e.g. 403 wrong app) will never change; stop retrying.
      // Broadcasting has already stopped, so dispatch drops the driver once
      // their location goes stale.
    }
    // Clear only the mark this attempt sent. A newer one stays pending.
    if ((await storage.getItem(PENDING_OFFLINE_KEY)) !== raw) return false;
    await storage.removeItem(PENDING_OFFLINE_KEY);
    return true;
  }

  return {
    /** Records that the server must be told the driver went offline. */
    async mark(): Promise<void> {
      const ownerId = await getOwnerId();
      if (!ownerId) return;
      const mark: PendingMark = { ownerId, markedAt: new Date().toISOString() };
      await storage.setItem(PENDING_OFFLINE_KEY, JSON.stringify(mark));
    },

    /**
     * Sends the pending go-offline, if any. One request at a time: callers
     * during a send share it. Resolves true when nothing is left pending,
     * false when it should be retried later. Never rejects.
     */
    sync(): Promise<boolean> {
      if (!inFlight) {
        inFlight = attempt()
          .catch(() => false)
          .finally(() => {
            inFlight = null;
          });
      }
      return inFlight;
    },

    /**
     * Going online: forget the pending go-offline, and wait for one already
     * in flight so it cannot reach the server after the go-online request.
     */
    async cancel(): Promise<void> {
      await storage.removeItem(PENDING_OFFLINE_KEY);
      if (inFlight) await inFlight;
    },

    async isPending(): Promise<boolean> {
      return parseMark(await storage.getItem(PENDING_OFFLINE_KEY)) !== null;
    },
  };
}
