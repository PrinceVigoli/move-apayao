import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { API_BASE_URL } from "@/lib/api-config";
import { appHeaders } from "@/lib/app-variant";
import { createPendingSignOuts, type PendingSignOut } from "@/lib/pending-sign-out-core";

/** On a weak signal the phone itself waits for an answer without end. */
const LIMIT_MS = 12_000;

async function tellServer({ refreshToken, pushToken }: PendingSignOut): Promise<boolean> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), LIMIT_MS);
  try {
    const { status } = await fetch(`${API_BASE_URL.replace(/\/+$/, "")}/api/auth/logout`, {
      method: "POST",
      headers: { ...appHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(pushToken ? { refreshToken, pushToken } : { refreshToken }),
      signal: stop.signal,
    });
    // The server's own answer; a Wi-Fi sign-in page answers 200.
    return status === 204;
  } finally {
    clearTimeout(timer);
  }
}

const pending = createPendingSignOuts({
  // The refresh token is a secret, so it is kept where the session keeps it.
  storage:
    Platform.OS === "web"
      ? AsyncStorage
      : {
          getItem: (key) => SecureStore.getItemAsync(key),
          setItem: (key, value) => SecureStore.setItemAsync(key, value),
          removeItem: (key) => SecureStore.deleteItemAsync(key),
        },
  send: tellServer,
});

export const keepSignOut = pending.add;
export const forgetSignOuts = pending.forgetUser;
export const sendPendingSignOuts = pending.sendAll;
export const signOutsSettled = pending.settled;
