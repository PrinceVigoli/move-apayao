import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { onlineManager } from "@tanstack/react-query";
import { getDriverOfficePhone } from "@workspace/api-client-react";
import { createOfficePhoneStore } from "@/lib/office-phone-core";
import { getSessionUserId, hasSession } from "@/lib/session";

/**
 * The MOVE office number on this phone (lib/office-phone-core.ts), with the
 * phone's storage and the MOVE server. AuthContext runs it.
 */
const store = createOfficePhoneStore({
  storage: AsyncStorage,
  // The account id stays on the phone when a session ends by itself.
  signedIn: async () => (hasSession() ? getSessionUserId() : null),
  ask: (signal) => getDriverOfficePhone({ signal }),
  now: Date.now,
});

// At app start, before anybody is signed in and without signal.
void store.load();

/** The number to call, or null: then there is no call button. Never wait for it. */
export function useOfficePhone(): string | null {
  return useSyncExternalStore(store.subscribe, store.getPhone, store.getPhone);
}

export const refreshOfficePhone = (): void => void store.refresh();

/** The town in this session's profile (DriverGateContext). Another town may have another number. */
export const setOfficePhoneTown = (town: string | null): void => void store.townIs(town);

/** Asks when the app is opened and when signal is back; the result stops it. */
export function startOfficePhone(): () => void {
  const stopOnline = onlineManager.subscribe((online) => {
    if (online) refreshOfficePhone();
  });
  const appState = AppState.addEventListener("change", (state) => {
    if (state === "active") refreshOfficePhone();
  });
  return () => {
    stopOnline();
    appState.remove();
  };
}

/** Deliberate sign-out (lib/session.ts). */
export const forgetOfficePhone = (): Promise<void> => store.forget();
