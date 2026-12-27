import AsyncStorage from "@react-native-async-storage/async-storage";
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import Constants from "expo-constants";
import type { PersistedClient, Persister } from "@tanstack/react-query-persist-client";
import { getSessionUserId } from "@/lib/session";
import { shouldPersistQuery } from "@/lib/query-persist-rules";

export { shouldPersistQuery };

/** Saved data is dropped after a day; the QueryClient's gcTime matches. */
export const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const storagePersister = createAsyncStoragePersister({
  storage: AsyncStorage,
  key: "moveapayao.queryCache.v1",
});

type OwnedClient = PersistedClient & { owner?: string };

/**
 * Ties the saved cache to the signed-in user. Every save is stamped with the
 * session user id, and a restore only succeeds when that id matches the
 * current session, so a cache left behind by a failed clear is never shown to
 * another account. With no known session user nothing is saved or restored.
 */
export const queryPersister: Persister = {
  async persistClient(client) {
    const owner = await getSessionUserId();
    if (!owner) return;
    const stamped: OwnedClient = { ...client, owner };
    await storagePersister.persistClient(stamped);
  },
  async restoreClient() {
    const saved = (await storagePersister.restoreClient()) as OwnedClient | undefined;
    if (!saved) return undefined;
    const owner = await getSessionUserId();
    if (!owner || saved.owner !== owner) {
      await storagePersister.removeClient();
      return undefined;
    }
    // What may not be saved any more is not read back either.
    const queries = saved.clientState.queries.filter((query) => shouldPersistQuery(query));
    return { ...saved, clientState: { ...saved.clientState, queries } };
  },
  removeClient: () => storagePersister.removeClient(),
};

/** Changing the app version discards the saved cache (shape may have changed). */
export const CACHE_BUSTER = Constants.expoConfig?.version ?? "0";

// The persister writes at most once per throttle interval (default 1 s), so a
// write queued by queryClient.clear() could land just after the removal.
const PERSIST_THROTTLE_MS = 1000;

/**
 * Removes the saved cache from the device. Call after queryClient.clear() on
 * sign-out or session death. It removes now, then once more after the throttle
 * interval has passed so a pending throttled write cannot bring saved data
 * back.
 */
export async function clearPersistedCache(): Promise<void> {
  await queryPersister.removeClient();
  setTimeout(() => {
    void Promise.resolve(queryPersister.removeClient()).catch(() => undefined);
  }, PERSIST_THROTTLE_MS + 500);
}
