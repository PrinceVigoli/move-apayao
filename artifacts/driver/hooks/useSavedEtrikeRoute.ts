import { useEffect, useSyncExternalStore } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  createSavedRouteStore,
  type SavableEtrikeRoute,
  type SavedEtrikeRoute,
} from "@/lib/etrike-saved-route";
import { getSessionUserId } from "@/lib/session";

const store = createSavedRouteStore({
  storage: AsyncStorage,
  signedIn: getSessionUserId,
  now: Date.now,
});

/**
 * The signed-in driver's e-trike route from the phone. `undefined` while it is
 * being read; null when there is none (or no driver).
 */
export function useSavedEtrikeRoute(userId: string | undefined): SavedEtrikeRoute | null | undefined {
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  useEffect(() => {
    if (userId) void store.load(userId);
  }, [userId]);
  if (!userId) return null;
  return state.owner === userId ? state.route : undefined;
}

/** Keeps the server's answer; writes only when the route itself changed. */
export const keepEtrikeRoute = (userId: string, route: SavableEtrikeRoute, polyline: string | null | undefined): void =>
  void store.keep(userId, route, polyline);

export const forgetEtrikeRoute = (): Promise<void> => store.forget();
