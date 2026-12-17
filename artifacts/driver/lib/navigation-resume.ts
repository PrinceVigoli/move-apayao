import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * Remembers which trip's navigation screen is open, so that tapping the
 * "Navigating to … — tap to return" notification after Android killed the
 * app still lands on the navigation screen (Part 25). While the app is only
 * in the background, the notification just brings it back with the screen
 * still open.
 *
 * The marker is owner-tagged, expires after 12 hours, and is cleared on an
 * explicit sign-out. Resuming re-fetches the trip first and only reopens a
 * trip that is still active and assigned to this driver
 * (hooks/useResumeNavigation.ts, rule 16).
 */
const KEY = "moveapayao.activeNavigation";

/** A marker older than this is dropped (review I5). */
export const RESUME_MAX_AGE_MS = 12 * 60 * 60 * 1000;

export interface ActiveNavigation {
  tripId: number;
  ownerId: string;
  savedAt: number;
}

// Every read and write goes through one chain, so a quick open-and-close can
// never land the remember after the forget (review M4).
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(work: () => Promise<T>): Promise<T> {
  const run = chain.then(work, work);
  chain = run.catch(() => undefined);
  return run;
}

export function rememberActiveNavigation(nav: { tripId: number; ownerId: string }): Promise<void> {
  return serial(async () => {
    const value: ActiveNavigation = { ...nav, savedAt: Date.now() };
    await AsyncStorage.setItem(KEY, JSON.stringify(value)).catch(() => undefined);
  });
}

/** Forgets the marker; with a trip id, only if it is that trip's. */
export function forgetActiveNavigation(tripId?: number): Promise<void> {
  return serial(async () => {
    if (tripId !== undefined) {
      const current = await read();
      if (current && current.tripId !== tripId) return;
    }
    await AsyncStorage.removeItem(KEY).catch(() => undefined);
  });
}

/** The marker, or null when there is none or it is older than 12 hours. */
export function readActiveNavigation(nowMs = Date.now()): Promise<ActiveNavigation | null> {
  return serial(async () => {
    const nav = await read();
    if (nav && Math.abs(nowMs - nav.savedAt) > RESUME_MAX_AGE_MS) {
      await AsyncStorage.removeItem(KEY).catch(() => undefined);
      return null;
    }
    return nav;
  });
}

async function read(): Promise<ActiveNavigation | null> {
  const raw = await AsyncStorage.getItem(KEY).catch(() => null);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<ActiveNavigation>;
    if (
      typeof v.tripId === "number" &&
      Number.isInteger(v.tripId) &&
      v.tripId > 0 &&
      typeof v.ownerId === "string" &&
      typeof v.savedAt === "number" &&
      Number.isFinite(v.savedAt)
    ) {
      return { tripId: v.tripId, ownerId: v.ownerId, savedAt: v.savedAt };
    }
  } catch {
    // fall through: a corrupt marker counts as none
  }
  return null;
}

// ── Session memory: was navigation used for this trip? (review I3) ──────────

const usedThisSession = new Set<number>();

/** The navigation screen was opened for this trip in this app session. */
export function markNavigationUsed(tripId: number): void {
  usedThisSession.add(tripId);
}

/** Start trip reopens navigation for the drop-off only when this is true. */
export function wasNavigationUsed(tripId: number): boolean {
  return usedThisSession.has(tripId);
}

/** Explicit sign-out (review M3): nothing of this driver's navigation carries over. */
export function clearNavigationOnSignOut(): Promise<void> {
  usedThisSession.clear();
  return forgetActiveNavigation();
}
