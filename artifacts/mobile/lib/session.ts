import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { backgroundFetch } from "@workspace/api-client-react";
import { API_BASE_URL } from "@/lib/api-config";
import { createSignOuts } from "@/lib/pending-sign-out";
import {
  isSession,
  refreshSession,
  requestPasswordReset as askForReset,
  START_WAIT_MS,
  within,
  type SessionTokens,
} from "@/lib/session-core";

/**
 * Session storage and token refresh for the app.
 *
 * Holds a short-lived access token in memory
 * and persists the refresh token (plus a cached copy of the access token) in
 * AsyncStorage so the user stays signed in across app restarts.
 *
 * Concurrency note: many screens fire requests at once, and after a cold
 * start they can all discover an expired token simultaneously. `refreshPromise`
 * makes sure only ONE refresh request is ever in flight — without it, several
 * parallel refreshes would each rotate the token, and every rotation but the
 * last would be treated by the server as a replayed token, logging the user
 * out for what is really just normal app startup.
 */

const ACCESS_KEY = "moveapayao.accessToken";
const REFRESH_KEY = "moveapayao.refreshToken";
const EXPIRY_KEY = "moveapayao.expiresAt";
const PUSH_TOKEN_KEY = "moveapayao.passengerPushToken";
const SIGN_OUTS_KEY = "moveapayao.pendingSignOuts";

// Refresh a little early so a request never leaves with a token that expires
// while it is in flight.
const EXPIRY_SKEW_MS = 60_000;

export interface AuthUser {
  id: string;
  email: string;
  phone?: string | null;
  fullName?: string | null;
  role: string;
  avatarUrl?: string | null;
  isActive: boolean;
}

interface SessionPayload extends SessionTokens {
  user?: AuthUser;
}

let accessToken: string | null = null;
let refreshToken: string | null = null;
let expiresAt = 0;
let refreshPromise: Promise<string | null> | null = null;

type Listener = () => void;
const listeners = new Set<Listener>();

function notify() {
  listeners.forEach((l) => l());
}

export function onSessionChange(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

function base(): string {
  return API_BASE_URL.replace(/\/+$/, "");
}

export async function loadStoredSession(): Promise<boolean> {
  const legacy = await AsyncStorage.getItem(REFRESH_KEY);
  refreshToken =
    Platform.OS === "web" ? legacy : await SecureStore.getItemAsync(REFRESH_KEY);
  if (!refreshToken && legacy && Platform.OS !== "web") {
    refreshToken = legacy;
    await SecureStore.setItemAsync(REFRESH_KEY, legacy);
  }
  accessToken = null;
  expiresAt = 0;
  await AsyncStorage.multiRemove([ACCESS_KEY, EXPIRY_KEY, ...(Platform.OS === "web" ? [] : [REFRESH_KEY])]);
  return !!refreshToken;
}

export async function persistSession(s: SessionPayload): Promise<void> {
  accessToken = s.accessToken;
  refreshToken = s.refreshToken;
  expiresAt = Date.now() + s.expiresIn * 1000;
  if (Platform.OS === "web") await AsyncStorage.setItem(REFRESH_KEY, refreshToken);
  else await SecureStore.setItemAsync(REFRESH_KEY, refreshToken);
  notify();
}

export async function clearSession(): Promise<void> {
  accessToken = null;
  refreshToken = null;
  expiresAt = 0;
  await AsyncStorage.multiRemove([ACCESS_KEY, REFRESH_KEY, EXPIRY_KEY]);
  if (Platform.OS !== "web") await SecureStore.deleteItemAsync(REFRESH_KEY);
  notify();
}

export function hasSession(): boolean {
  return !!refreshToken;
}

function doRefresh(): Promise<string | null> {
  return refreshSession<SessionPayload>({
    // Kept at once, also when the passenger just left the app: Android may end
    // it there, and the old token is no good any more an hour later.
    fetchFn: backgroundFetch,
    baseUrl: base(),
    currentToken: () => refreshToken,
    save: persistSession,
    clear: clearSession,
  });
}

/**
 * Returns a usable access token, refreshing first if it is expired or close
 * to it. Returns null when there is no token right now: no signal, or the
 * user needs to sign in again. hasSession() tells the two apart.
 */
export async function getAccessToken(): Promise<string | null> {
  if (accessToken && Date.now() < expiresAt - EXPIRY_SKEW_MS) {
    return accessToken;
  }
  if (!refreshToken) return null;

  if (!refreshPromise) {
    refreshPromise = doRefresh().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

/**
 * A token in place of one the server refused, though this phone thought it was
 * still good (its clock was set back). A newer one that is already here is used
 * as it is.
 */
export function replaceAccessToken(refused: string): Promise<string | null> {
  if (accessToken === refused) accessToken = null;
  return getAccessToken();
}

/* ------------------------------------------------------------------ */
/* Auth calls                                                          */
/* ------------------------------------------------------------------ */

async function authPost<T>(path: string, body: unknown): Promise<T> {
  const resp = await fetch(`${base()}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(
      (data as { error?: string }).error ?? "Something went wrong",
    );
  }
  return data as T;
}

export async function signIn(
  identifier: string,
  password: string,
): Promise<AuthUser> {
  const data = await authPost<SessionPayload & { user: AuthUser }>(
    "/api/auth/login",
    {
      identifier,
      password,
    },
  );
  if (!isSession(data)) throw new Error("Could not sign in. Please try again.");
  await persistSession(data);
  return data.user;
}

export interface SignUpDetails {
  email: string;
  password: string;
  fullName: string;
  phone?: string;
  role: "passenger" | "driver_applicant";
  vehicleType?: string;
  licenseNumber?: string;
  plateNumber?: string;
  vehicleColor?: string;
  acceptedTerms: true;
  termsVersion: string;
  /** Separate from the Terms (Data Privacy Act consent). */
  acceptedPrivacy: true;
  privacyVersion: string;
  /** Passengers: 18 or older, or guardian permission. */
  ageConfirmed: true;
}

export async function signUp(details: SignUpDetails): Promise<AuthUser> {
  const data = await authPost<SessionPayload & { user: AuthUser }>(
    "/api/auth/register",
    details,
  );
  if (!isSession(data)) throw new Error("Could not create your account. Please try again.");
  await persistSession(data);
  return data.user;
}

const signOuts = createSignOuts({
  read: () => (Platform.OS === "web" ? AsyncStorage.getItem(SIGN_OUTS_KEY) : SecureStore.getItemAsync(SIGN_OUTS_KEY)),
  write: (list) => {
    if (Platform.OS === "web") {
      return list === null ? AsyncStorage.removeItem(SIGN_OUTS_KEY) : AsyncStorage.setItem(SIGN_OUTS_KEY, list);
    }
    return list === null ? SecureStore.deleteItemAsync(SIGN_OUTS_KEY) : SecureStore.setItemAsync(SIGN_OUTS_KEY, list);
  },
  pushTokenInUse: () => AsyncStorage.getItem(PUSH_TOKEN_KEY),
  post: (body, signal) =>
    fetch(`${base()}/api/auth/logout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    }),
});

/** Tells the server about sign-outs it has not heard of (no signal then). Never throws. */
export const finishSignOuts = (): Promise<void> => signOuts.flush();

export async function signOut(): Promise<void> {
  // Without signal the phone still signs out after a few seconds. A refresh
  // that answers later is ignored (refreshSession).
  const authToken = await within(getAccessToken(), START_WAIT_MS, null);
  const token = refreshToken;
  const pushToken = await AsyncStorage.getItem(PUSH_TOKEN_KEY);
  if (authToken && pushToken) {
    // An old server takes the phone off only here, not at the logout below.
    await within(
      fetch(`${base()}/api/notifications/device`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${authToken}` },
        body: JSON.stringify({ token: pushToken }),
      }).catch(() => undefined),
      START_WAIT_MS,
      undefined,
    );
  }
  // Kept until the server has heard it, which without signal is later.
  if (token) await signOuts.add({ refreshToken: token, pushToken });
  await AsyncStorage.removeItem(PUSH_TOKEN_KEY);
  await clearSession();
  void finishSignOuts();
}

export async function requestPasswordReset(email: string): Promise<string> {
  return askForReset(fetch, base(), email);
}
