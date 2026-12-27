import AsyncStorage from "@react-native-async-storage/async-storage";
import { backgroundFetch } from "@workspace/api-client-react";
import { API_BASE_URL } from "@/lib/api-config";
import { appHeaders } from "@/lib/app-variant";
import { forceRefreshAccessToken, getAccessToken, getSessionUserId } from "@/lib/session";
import { createSosEngine, sosRequest } from "@/lib/sos-engine";

/**
 * The app's one SOS outbox (review B6), built from AsyncStorage, the shared
 * session store and backgroundFetch, like lib/location-task.ts, so the headless
 * background task can use it without React. The logic and its tests live in
 * lib/sos-engine.ts and lib/sos-core.ts.
 */
const engine = createSosEngine({
  store: AsyncStorage,
  getOwnerId: getSessionUserId,
  getToken: getAccessToken,
  refreshToken: forceRefreshAccessToken,
  request: sosRequest(backgroundFetch, API_BASE_URL, appHeaders),
  now: () => Date.now(),
});

export const subscribeSos = engine.subscribe;
export const readSos = engine.readSos;
export const readStoredSosAnyOwner = engine.readAnyOwner;
export const storeNewSos = engine.storeNewSos;
export const recordSosFix = engine.recordSosFix;
export const requestCancel = engine.requestCancel;
export const applyPoll = engine.applyPoll;
export const forgetSos = engine.forgetSos;
export const forgetStoredSosAnyOwner = engine.forgetAnyOwner;
export const drainSos = engine.drain;
