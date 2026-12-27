import { useSyncExternalStore } from "react";
import NetInfo, { type NetInfoState } from "@react-native-community/netinfo";
import { onlineManager } from "@tanstack/react-query";
import { isOfflineState, setDeviceOffline } from "@/lib/offline-errors";

let offline = false;
const listeners = new Set<() => void>();
let started = false;

function apply(state: NetInfoState): boolean {
  const next = isOfflineState(state);
  setDeviceOffline(next, state.isConnected === false);
  if (next === offline) return next;
  offline = next;
  listeners.forEach((l) => l());
  return next;
}

/**
 * Starts watching connectivity (once). Connects React Query's onlineManager to
 * NetInfo so queries pause while offline and refetch when signal returns.
 */
export function startNetworkMonitoring(): void {
  if (started) return;
  started = true;
  onlineManager.setEventListener((setOnline) =>
    NetInfo.addEventListener((state) => {
      setOnline(!apply(state));
    }),
  );
  // Make sure the offline flag is tracked even if nothing subscribes later.
  NetInfo.fetch()
    .then((state) => apply(state))
    .catch(() => undefined);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** True while the device is offline (see isOfflineState for the rule). */
export function useIsOffline(): boolean {
  return useSyncExternalStore(subscribe, () => offline, () => false);
}
