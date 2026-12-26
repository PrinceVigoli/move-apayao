import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { backgroundFetch } from "@workspace/api-client-react";
import { API_BASE_URL } from "@/lib/api-config";
import { appHeaders } from "@/lib/app-variant";
import { driverGreeting } from "@/lib/greeting";
import { SESSION_ENDED_KEY, jwtSubject } from "@/lib/location-queue-core";
import { PENDING_OFFLINE_KEY } from "@/lib/pending-offline-core";
import { forgetSignOuts, keepSignOut, sendPendingSignOuts, takePhoneOff } from "@/lib/pending-sign-out";
import { SOS_STATE_KEY, parseSosState, sosNotDelivered } from "@/lib/sos-core";
import { withinTime } from "@/lib/within-time";
import { WRONG_SERVICE_APP_CODE, WrongServiceAppError } from "@/lib/wrong-app";
import { jwtStringClaim, restoredSessionIdentity, type SessionIdentity } from "@/lib/session-identity";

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
const PUSH_TOKEN_KEY = "moveapayao.driverPushToken";
const SESSION_USER_KEY = "moveapayao.sessionUserId";
// The account's role, beside its id (final review B-I2). Removed with the session.
const SESSION_ROLE_KEY = "moveapayao.sessionUserRole";
// The first letter of the name, for the round profile button of a start
// without signal. Never the name itself. Removed with the session.
const SESSION_INITIAL_KEY = "moveapayao.sessionUserInitial";

// Refresh a little early so a request never leaves with a token that expires
// while it is in flight.
const EXPIRY_SKEW_MS = 60_000;

/**
 * If the answer is lost, the same token must be shown again within an hour of
 * the first time (REFRESH_GRACE_MS on the server). Later it looks stolen, and
 * the driver is signed out.
 */
const REFRESH_TIMEOUT_MS = 20_000;

export interface AuthUser {
  id: string;
  email: string;
  phone?: string | null;
  fullName?: string | null;
  role: string;
  avatarUrl?: string | null;
  isActive: boolean;
  driverApplicationStatus?: "pending" | "approved" | "rejected" | "revoked";
  driverApplicationReason?: string | null;
}

interface SessionPayload {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user?: AuthUser;
}

let accessToken: string | null = null;
let refreshToken: string | null = null;
let expiresAt = 0;
let refreshPromise: Promise<string | null> | null = null;
let storedSessionPromise: Promise<boolean> | null = null;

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

/**
 * True when a session exists, loading the stored refresh token first if this
 * runtime has not yet (the headless background task). No network.
 */
export function loadSessionIfStored(): Promise<boolean> {
  return ensureStoredSessionLoaded();
}

async function ensureStoredSessionLoaded(): Promise<boolean> {
  if (refreshToken) return true;
  if (!storedSessionPromise) {
    storedSessionPromise = loadStoredSession().finally(() => {
      storedSessionPromise = null;
    });
  }
  return storedSessionPromise;
}

export async function persistSession(s: SessionPayload): Promise<void> {
  accessToken = s.accessToken;
  refreshToken = s.refreshToken;
  expiresAt = Date.now() + s.expiresIn * 1000;
  if (Platform.OS === "web") await AsyncStorage.setItem(REFRESH_KEY, refreshToken);
  else await SecureStore.setItemAsync(REFRESH_KEY, refreshToken);
  const userId = s.user?.id ?? jwtSubject(s.accessToken);
  if (userId) await AsyncStorage.setItem(SESSION_USER_KEY, userId);
  // Final review B-I2: the role too (id and role only), so a restored
  // session knows its account without the network.
  const role = s.user?.role ?? jwtStringClaim(s.accessToken, "role");
  if (role) await AsyncStorage.setItem(SESSION_ROLE_KEY, role);
  if (s.user) await keepSessionInitial(s.user.id, driverGreeting(s.user.fullName).initial);
  // Signed in again: location points may be recorded once more.
  await AsyncStorage.removeItem(SESSION_ENDED_KEY);
  notify();
}

/**
 * The signed-in user's id, from stored session data (no network), so it is
 * still known while the access token is expired. Null when signed out.
 */
export async function getSessionUserId(): Promise<string | null> {
  return (await AsyncStorage.getItem(SESSION_USER_KEY)) ?? jwtSubject(accessToken);
}

/** Saves the first letter of this account's name; nothing for an account that is not signed in (any more). */
export async function keepSessionInitial(userId: string, initial: string | null): Promise<void> {
  if ((await getSessionUserId()) !== userId) return;
  if (initial) await AsyncStorage.setItem(SESSION_INITIAL_KEY, initial);
  else await AsyncStorage.removeItem(SESSION_INITIAL_KEY);
}

/**
 * The restored session's account id and role (final review B-I2), from
 * stored session data and the access token's claims; no network. Null when
 * signed out or unknown.
 */
export async function getSessionIdentity(): Promise<SessionIdentity | null> {
  if (!hasSession()) return null;
  const [storedId, storedRole, storedInitial] = await Promise.all([
    AsyncStorage.getItem(SESSION_USER_KEY).catch(() => null),
    AsyncStorage.getItem(SESSION_ROLE_KEY).catch(() => null),
    AsyncStorage.getItem(SESSION_INITIAL_KEY).catch(() => null),
  ]);
  return restoredSessionIdentity({ storedId, storedRole, accessToken, storedInitial });
}

/** Per-account cache of the charging-stations list; removed with the session. */
export const CHARGING_CACHE_KEY = "moveapayao.chargingStations";

/**
 * Why a session ends:
 *  - "signed-out": the user chose to sign out. Device data of the account
 *    (the owner-tagged location queue) is removed with it.
 *  - "expired": the server refused the refresh token (401). The user did not
 *    choose this, so trip evidence is kept: the location queue and its owner
 *    tag stay, and upload resumes if the same driver signs in again. Owner
 *    tagging means another account never uploads these points (a different
 *    sign-in replaces the owner and the queue is discarded on next read).
 */
export type SessionEndReason = "signed-out" | "expired";

export async function clearSession(reason: SessionEndReason = "signed-out"): Promise<void> {
  accessToken = null;
  refreshToken = null;
  expiresAt = 0;
  if (reason === "signed-out") {
    // Remove the owner first so any enqueue that runs from here on is dropped,
    // then clear the queue through its lock so an enqueue already in progress
    // can't write the old points back. Lazy import: location-queue imports session.
    await AsyncStorage.removeItem(SESSION_USER_KEY);
    const { clearLocationQueue } = await import("@/lib/location-queue");
    await clearLocationQueue();
    // The office number was given to this driver. office-phone imports session too.
    const { forgetOfficePhone } = await import("@/lib/office-phone");
    await forgetOfficePhone();
    // A go-offline still waiting to be sent belongs to this account too; the
    // server's logout takes the driver out of the pool anyway.
    await AsyncStorage.multiRemove([PENDING_OFFLINE_KEY, SESSION_ENDED_KEY]);
    // The SOS outbox (Task 44, review I4): never silently dropped. One the
    // office already has goes (it stays open there). One that never reached
    // the office is kept, after the sign-out confirmation said so: the
    // sign-in screen shows "SOS not sent" with Call 911, and the same driver
    // signing in sends it. Its owner tag keeps another account from ever
    // sending it. An involuntary sign-out keeps it too (rule 18), and the
    // office number with it.
    const sos = parseSosState(await AsyncStorage.getItem(SOS_STATE_KEY).catch(() => null));
    if (!sosNotDelivered(sos)) await AsyncStorage.removeItem(SOS_STATE_KEY);
  } else {
    // Keep what was queued (rule 18), but queue nothing captured from now
    // on: keeping data is not a licence to record without a session. The
    // queue store drops later points until the next sign-in clears this.
    await AsyncStorage.setItem(SESSION_ENDED_KEY, new Date().toISOString());
  }
  await AsyncStorage.multiRemove([
    ACCESS_KEY,
    REFRESH_KEY,
    EXPIRY_KEY,
    CHARGING_CACHE_KEY,
    SESSION_ROLE_KEY,
    SESSION_INITIAL_KEY,
  ]);
  if (Platform.OS !== "web") await SecureStore.deleteItemAsync(REFRESH_KEY);
  notify();
}

export function hasSession(): boolean {
  return !!refreshToken;
}

async function readStoredRefreshToken(): Promise<string | null> {
  return Platform.OS === "web"
    ? AsyncStorage.getItem(REFRESH_KEY)
    : SecureStore.getItemAsync(REFRESH_KEY);
}

async function doRefresh(): Promise<string | null> {
  if (!refreshToken) return null;
  // The headless background task and the app can run in separate JS runtimes,
  // each with its own memory. If the other one already rotated the token, the
  // newer copy is in storage; presenting our stale copy would look like a
  // replay to the server.
  const stored = await readStoredRefreshToken().catch(() => null);
  if (stored) refreshToken = stored;
  const sent = refreshToken;
  try {
    // Also while the phone is locked: without a new token the passengers lose the vehicle.
    const resp = await backgroundFetch(`${base()}/api/auth/refresh`, {
      method: "POST",
      headers: { ...appHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: sent }),
      timeoutMs: REFRESH_TIMEOUT_MS,
    });
    const data = resp.ok ? ((await resp.json()) as SessionPayload) : null;
    // Signed out before the answer came: it must not sign the driver in again.
    if (refreshToken !== sent) return null;
    if (!data) {
      // 401 means the refresh token is dead — sign out rather than retrying.
      // The user did not choose this, so the queued GPS is kept.
      if (resp.status === 401) await clearSession("expired");
      return null;
    }
    await persistSession(data);
    return data.accessToken;
  } catch {
    // Network failure: keep the stored session so the user isn't signed out
    // just because they walked into a dead zone.
    return null;
  }
}

/**
 * Returns a usable access token, refreshing first if it is expired or close
 * to it. Returns null when the user needs to sign in again.
 */
export async function getAccessToken(): Promise<string | null> {
  if (accessToken && Date.now() < expiresAt - EXPIRY_SKEW_MS) {
    return accessToken;
  }
  // Android may start the headless background-location task after killing the
  // React process. In that case module memory is empty even though SecureStore
  // still has a valid refresh token, so hydrate it here rather than relying on
  // AuthProvider having mounted first.
  if (!refreshToken && !(await ensureStoredSessionLoaded())) return null;

  if (!refreshPromise) {
    refreshPromise = doRefresh().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

/**
 * Refreshes now, whatever the stored expiry says (Task 44 review I1): the
 * server answered 401 to a token the device clock thinks is valid (a clock
 * corrected backwards). Shares an in-flight refresh. "expired": the refresh
 * token was refused, so the session ended (clearSession("expired")).
 */
export async function forceRefreshAccessToken(): Promise<
  { kind: "token"; token: string } | { kind: "expired" } | { kind: "network" }
> {
  if (!refreshToken && !(await ensureStoredSessionLoaded())) return { kind: "expired" };
  if (!refreshPromise) {
    refreshPromise = doRefresh().finally(() => {
      refreshPromise = null;
    });
  }
  const token = await refreshPromise;
  if (token) return { kind: "token", token };
  return hasSession() ? { kind: "network" } : { kind: "expired" };
}

/* ------------------------------------------------------------------ */
/* Auth calls                                                          */
/* ------------------------------------------------------------------ */

async function authPost<T>(path: string, body: unknown): Promise<T> {
  const resp = await fetch(`${base()}${path}`, {
    method: "POST",
    headers: { ...appHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const { error, code } = data as { error?: string; code?: string };
    if (resp.status === 403 && code === WRONG_SERVICE_APP_CODE) {
      throw new WrongServiceAppError(error ?? "Wrong app for this account");
    }
    throw new Error(error ?? "Something went wrong");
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
  await forgetSignOuts(data.user.id);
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
  /** Part 14: required by the server for a driver-app sign-up (X-Move-App). */
  municipality?: string;
  acceptedTerms: true;
  termsVersion: string;
  /** Separate from the Terms (Data Privacy Act consent). */
  acceptedPrivacy: true;
  privacyVersion: string;
}

export async function signUp(details: SignUpDetails): Promise<AuthUser> {
  const data = await authPost<SessionPayload & { user: AuthUser }>(
    "/api/auth/register",
    details,
  );
  await forgetSignOuts(data.user.id);
  await persistSession(data);
  return data.user;
}

/** On a weak signal the phone itself waits for an answer without end. */
const SIGN_OUT_WAIT_MS = 5_000;

export async function signOut(): Promise<void> {
  const token = refreshToken;
  const userId = await getSessionUserId();
  const authToken = await withinTime(getAccessToken(), SIGN_OUT_WAIT_MS).catch(() => null);
  const pushToken = await AsyncStorage.getItem(PUSH_TOKEN_KEY);
  // Kept until the server answers: without signal it is told later.
  const newest = refreshToken ?? token;
  if (newest) await keepSignOut({ userId, refreshToken: newest, pushToken });
  await AsyncStorage.removeItem(PUSH_TOKEN_KEY);
  await clearSession();
  // Only now: nothing waits for the network, and an app that is closed in the
  // middle of this is not left signed in.
  void sendPendingSignOuts(authToken && pushToken ? () => takePhoneOff(authToken, pushToken) : undefined);
}

export async function requestPasswordReset(email: string): Promise<string> {
  const data = await authPost<{ message: string }>(
    "/api/auth/forgot-password",
    { email },
  );
  return data.message;
}
