import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * Remembers which trip's navigation screen is open, so that tapping the
 * "Navigating to … — tap to return" notification after Android killed the
 * app still lands on the navigation screen (Part 25). While the app is only
 * in the background, the notification just brings it back with the screen
 * still open. Owner-tagged, so another account never resumes it.
 *
 * Opening the screen is display only: the screen fetches the trip again and
 * closes itself unless it is still navigable (rule 16).
 */
const KEY = "moveapayao.activeNavigation";

export interface ActiveNavigation {
  tripId: number;
  ownerId: string;
}

export async function rememberActiveNavigation(nav: ActiveNavigation): Promise<void> {
  await AsyncStorage.setItem(KEY, JSON.stringify(nav)).catch(() => undefined);
}

export async function forgetActiveNavigation(tripId?: number): Promise<void> {
  if (tripId !== undefined) {
    const current = await readActiveNavigation();
    if (current && current.tripId !== tripId) return;
  }
  await AsyncStorage.removeItem(KEY).catch(() => undefined);
}

export async function readActiveNavigation(): Promise<ActiveNavigation | null> {
  const raw = await AsyncStorage.getItem(KEY).catch(() => null);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<ActiveNavigation>;
    if (typeof v.tripId === "number" && Number.isInteger(v.tripId) && v.tripId > 0 && typeof v.ownerId === "string") {
      return { tripId: v.tripId, ownerId: v.ownerId };
    }
  } catch {
    // fall through
  }
  return null;
}
