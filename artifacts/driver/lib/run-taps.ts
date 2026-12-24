import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { QueryClient } from "@tanstack/react-query";
import {
  bookingRequestId,
  checkInFixedLoopReservation,
  controlFixedLoopRun,
  getDriverManifest,
  getGetFixedLoopManifestQueryKey,
  getListFixedLoopOperatorRunsQueryKey,
  recordFixedLoopHop,
  type FixedLoopManifestResponse,
} from "@workspace/api-client-react";
import { APP_VARIANT } from "@/lib/app-variant";
import { isDeviceOffline } from "@/lib/offline-errors";
import { createTapEngine } from "@/lib/run-taps-engine";
import { withAnswer } from "@/lib/run-taps-core";
import { forceRefreshAccessToken, getAccessToken } from "@/lib/session";

/**
 * The e-jeep driver's tap list on this phone (lib/run-taps-engine.ts), with
 * the phone's storage and the MOVE server. AuthContext runs it, so taps are
 * also sent while another screen is open. hooks/useRunTaps.ts shows it.
 */

let client: QueryClient | null = null;

/** With the session the engine has checked, not whichever is there a moment later. */
const as = (token: string, signal: AbortSignal): RequestInit => ({
  signal,
  headers: { authorization: `Bearer ${token}` },
});

const engine = createTapEngine<FixedLoopManifestResponse>({
  storage: AsyncStorage,
  send(tap, signal, token): Promise<unknown> {
    const options = as(token, signal);
    switch (tap.kind) {
      case "on":
        return recordFixedLoopHop(tap.runId, { tapId: tap.tapId, kind: tap.kind }, options);
      case "off":
        return recordFixedLoopHop(tap.runId, { tapId: tap.tapId, kind: tap.kind, reservationId: tap.reservationId }, options);
      case "board":
      case "no_show":
        return checkInFixedLoopReservation(tap.reservationId, { action: tap.kind }, options);
      case "arrive":
        // Whoever is due here stays on board until "− 1 got off". An old server ignores keepBoarded.
        return controlFixedLoopRun(
          tap.runId,
          { action: "next_stop", expectedStopIndex: tap.fromIndex, keepBoarded: true },
          options,
        );
    }
  },
  async readTrip(runId, signal, token) {
    const trip = await getDriverManifest(runId, as(token, signal));
    // A Wi-Fi sign-in page also comes with status 200.
    if (trip?.run?.id !== runId) throw new Error("Not an answer from MOVE");
    client?.setQueryData(getGetFixedLoopManifestQueryKey(runId), trip);
    return trip;
  },
  savedTrip: (runId) => client?.getQueryData<FixedLoopManifestResponse>(getGetFixedLoopManifestQueryKey(runId)),
  async apply(tap, answer) {
    if (!client) return;
    const key = getGetFixedLoopManifestQueryKey(tap.runId);
    // A list that was asked for before this tap must not come in after its answer.
    await client.cancelQueries({ queryKey: key });
    client.setQueryData<FixedLoopManifestResponse>(key, (trip) => trip && withAnswer(trip, tap, answer));
  },
  refresh(runId) {
    void client?.invalidateQueries({ queryKey: getGetFixedLoopManifestQueryKey(runId) });
    // Every list of trips: a trip that ends also ends the precise location mode.
    void client?.invalidateQueries({ queryKey: getListFixedLoopOperatorRunsQueryKey() });
  },
  getAccessToken,
  renewSession: forceRefreshAccessToken,
  isOnline: () => !isDeviceOffline(),
  newId: bookingRequestId,
  now: Date.now,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
});

/** Sends taps from now on; the result stops it. Only the LGU app has e-jeep trips. */
export function startRunTaps(queryClient: QueryClient): () => void {
  if (APP_VARIANT !== "ejeep") return () => undefined;
  client = queryClient;
  engine.start();
  const stopWatching = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    if (/^\/api\/fixed-loop\/runs\/\d+\/manifest$/.test(String(event.query.queryKey[0]))) engine.recheck();
  });
  // Timers may have stood still in the background.
  const appState = AppState.addEventListener("change", (state) => {
    if (state === "active") engine.wake();
  });
  return () => {
    stopWatching();
    appState.remove();
    engine.stop();
    client = null;
  };
}

/** The signed-in driver, or null: then the taps stay on the phone, unsent. */
export const setRunTapsOwner = (userId: string | null): void => {
  if (APP_VARIANT === "ejeep") void engine.setOwner(userId);
};

export const runTapsState = engine.getState;
export const subscribeRunTaps = engine.subscribe;
/** Saves one tap of the driver. It is shown and sent by itself. */
export const addRunTap = engine.add;
export const undoRunTap = engine.undo;
export const dismissLostTaps = engine.dismissLost;
/** Sends all waiting taps now. False: some are still only on this phone. */
export const flushRunTaps = engine.flushNow;
export const unsentRunTaps = engine.unsent;
/** Signal is back (lib/network.ts). */
export const wakeRunTaps = engine.wake;
/** Explicit sign-out. */
export const clearRunTaps = engine.clear;
