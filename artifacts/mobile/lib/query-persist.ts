import AsyncStorage from "@react-native-async-storage/async-storage";
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import Constants from "expo-constants";
import { stripLivePositions } from "@/lib/query-persist-rules";

export { shouldPersistQuery } from "@/lib/query-persist-rules";

/** Saved data is dropped after a day; the QueryClient's gcTime matches. */
export const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export const queryPersister = createAsyncStoragePersister({
  storage: AsyncStorage,
  key: "moveapayao.queryCache.v2",
  serialize: (client) => JSON.stringify(stripLivePositions(client)),
});

// The v1 copy could hold an e-jeep position: delete it at every start.
void AsyncStorage.removeItem("moveapayao.queryCache.v1").catch(() => undefined);

/** Changing the app version discards the saved cache (shape may have changed). */
export const CACHE_BUSTER = Constants.expoConfig?.version ?? "0";

// The persister writes at most once per throttle interval (default 1 s), so a
// write queued by queryClient.clear() could land just after the removal.
const PERSIST_THROTTLE_MS = 1000;

/**
 * Removes the saved cache from the device. Call after queryClient.clear() on
 * sign-out. It removes now, then once more after the throttle interval has
 * passed so a pending throttled write cannot bring saved data back.
 */
export async function clearPersistedCache(): Promise<void> {
  await queryPersister.removeClient();
  setTimeout(() => {
    void Promise.resolve(queryPersister.removeClient()).catch(() => undefined);
  }, PERSIST_THROTTLE_MS + 500);
}
