import AsyncStorage from "@react-native-async-storage/async-storage";
import { API_BASE_URL } from "@/lib/api-config";
import { appHeaders } from "@/lib/app-variant";
import { getAccessToken } from "@/lib/session";
import {
  FLUSH_CHUNK_SIZE,
  QUEUE_KEY,
  appendCapped,
  outcomeForStatus,
  parseQueue,
  removePoints,
  type QueuedPoint,
} from "@/lib/location-queue-core";

/**
 * Offline GPS queue. The background task enqueues every fix; flushLocationQueue
 * uploads them oldest-first in chunks of 200 to POST /drivers/locations/batch.
 * This module is also used from the headless background task, so it only
 * touches AsyncStorage and raw fetch, never React state.
 */

// Reads and writes of the stored array run one at a time so an enqueue from
// the task can't be lost under a concurrent flush removal.
let storageLock: Promise<unknown> = Promise.resolve();
function withStorageLock<T>(work: () => Promise<T>): Promise<T> {
  const run = storageLock.then(work, work);
  storageLock = run.catch(() => undefined);
  return run;
}

async function readQueue(): Promise<QueuedPoint[]> {
  return parseQueue(await AsyncStorage.getItem(QUEUE_KEY));
}

/** Appends points, keeping at most 6000 (the oldest are dropped first). */
export function enqueuePoints(points: QueuedPoint[]): Promise<void> {
  if (points.length === 0) return Promise.resolve();
  return withStorageLock(async () => {
    const next = appendCapped(await readQueue(), points);
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(next));
  });
}

export function queueSize(): Promise<number> {
  return withStorageLock(async () => (await readQueue()).length);
}

/** Drops every queued point (sign-out). */
export function clearLocationQueue(): Promise<void> {
  return withStorageLock(() => AsyncStorage.removeItem(QUEUE_KEY));
}

async function removeSent(sent: QueuedPoint[]): Promise<void> {
  await withStorageLock(async () => {
    const next = removePoints(await readQueue(), sent);
    if (next.length === 0) await AsyncStorage.removeItem(QUEUE_KEY);
    else await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(next));
  });
}

let inFlight: Promise<void> | null = null;

/**
 * Uploads queued points. Only one flush runs at a time; callers during a
 * flush share the running one. Never throws.
 */
export function flushLocationQueue(): Promise<void> {
  if (!inFlight) {
    inFlight = doFlush()
      .catch((e) => {
        console.warn("[location-queue] flush failed:", e instanceof Error ? e.message : e);
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

async function doFlush(): Promise<void> {
  if (!API_BASE_URL) return;
  const url = `${API_BASE_URL.replace(/\/+$/, "")}/api/drivers/locations/batch`;

  for (;;) {
    const chunk = (await withStorageLock(readQueue)).slice(0, FLUSH_CHUNK_SIZE);
    if (chunk.length === 0) return;

    // Fetch the token per chunk: a long backlog can outlive one access token.
    const token = await getAccessToken();
    if (!token) return; // Signed out: leave the points (sign-out clears them).

    let status: number;
    try {
      const resp = await fetch(url, {
        method: "POST",
        headers: {
          ...appHeaders(),
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ points: chunk }),
      });
      status = resp.status;
    } catch {
      return; // No signal: keep the chunk, try on the next run.
    }

    const outcome = outcomeForStatus(status);
    if (outcome === "keep-stop") return;
    if (outcome === "drop") {
      console.warn(`[location-queue] server rejected a chunk of ${chunk.length} points (400); dropping it`);
    }
    await removeSent(chunk);
  }
}
