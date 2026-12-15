import AsyncStorage from "@react-native-async-storage/async-storage";
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import Constants from "expo-constants";

export { shouldPersistQuery } from "@/lib/query-persist-rules";

/** Saved data is dropped after a day; the QueryClient's gcTime matches. */
export const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export const queryPersister = createAsyncStoragePersister({
  storage: AsyncStorage,
  key: "moveapayao.queryCache.v1",
});

/** Changing the app version discards the saved cache (shape may have changed). */
export const CACHE_BUSTER = Constants.expoConfig?.version ?? "0";

/** Removes the saved cache from the device. Call on sign-out. */
export async function clearPersistedCache(): Promise<void> {
  await queryPersister.removeClient();
}
