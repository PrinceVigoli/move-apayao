import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import NetInfo from "@react-native-community/netinfo";
import { onlineManager } from "@tanstack/react-query";
import { isOfflineState, setDeviceOffline } from "@/lib/offline-errors";
import { flushLocationQueue } from "@/lib/location-queue";
import { sendPendingSignOuts } from "@/lib/pending-sign-out";
import { wakeRunTaps } from "@/lib/run-taps";
import { getAccessToken, hasSession } from "@/lib/session";

let offline = false;
const listeners = new Set<() => void>();
let started = false;

function apply(next: boolean) {
  setDeviceOffline(next);
  if (next === offline) return;
  const wasOffline = offline;
  offline = next;
  listeners.forEach((l) => l());
  // Also with nobody signed in.
  if (wasOffline && !next) void sendPendingSignOuts();
  // Signal is back: retry the token refresh that may have failed offline (at
  // a cold start the app stays signed in without one), then upload the
  // location points the phone queued while offline. The e-jeep taps read the
  // session themselves, with a time limit. All of them have one sender, so
  // repeated reconnect events are harmless.
  if (wasOffline && !next && hasSession()) {
    wakeRunTaps();
    void getAccessToken()
      .catch(() => null)
      .then(() => flushLocationQueue());
  }
}

/**
 * Starts watching connectivity (once). Connects React Query's onlineManager to
 * NetInfo so queries pause while offline and refetch when signal returns, and
 * flushes the driver location queue on an offline-to-online transition.
 */
export function startNetworkMonitoring(): void {
  if (started) return;
  started = true;
  void sendPendingSignOuts();
  // A weak signal may never count as offline, and then it never "comes back".
  AppState.addEventListener("change", (state) => {
    if (state === "active") void sendPendingSignOuts();
  });
  onlineManager.setEventListener((setOnline) =>
    NetInfo.addEventListener((state) => {
      const isOffline = isOfflineState(state);
      apply(isOffline);
      setOnline(!isOffline);
    }),
  );
  // Make sure the offline flag is tracked even if nothing subscribes later.
  NetInfo.fetch()
    .then((state) => apply(isOfflineState(state)))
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
