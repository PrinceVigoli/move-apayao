import AsyncStorage from "@react-native-async-storage/async-storage";
import { backgroundFetch } from "@workspace/api-client-react";
import { API_BASE_URL } from "@/lib/api-config";
import { appHeaders } from "@/lib/app-variant";
import { getAccessToken, getSessionUserId } from "@/lib/session";
import {
  FLUSH_CHUNK_SIZE,
  batchBody,
  createQueueStore,
  jwtSubject,
  outcomeForStatus,
} from "@/lib/location-queue-core";

/**
 * Offline GPS queue. The background task enqueues every fix; flushLocationQueue
 * uploads them oldest-first in chunks of 200 to POST /drivers/locations/batch.
 * This module is also used from the headless background task, so it only
 * touches AsyncStorage and backgroundFetch, never React state.
 *
 * The stored queue is tagged with the signed-in user's id (kept by session.ts,
 * so it is known even while the access token is expired and offline). Points
 * are only stored for, and uploaded as, that user.
 */

/** 200 points on a weak signal. A cut upload is sent again; the server knows the points it has. */
const UPLOAD_TIMEOUT_MS = 60_000;

const store = createQueueStore(AsyncStorage, getSessionUserId);

/** Appends points, keeping at most 6000 (the oldest are dropped first). */
export const enqueuePoints = store.enqueue;
export const queueSize = store.size;
/** Drops every queued point (sign-out). Goes through the same lock as enqueue. */
export const clearLocationQueue = store.clear;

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
    // peek discards points that belong to anyone but the signed-in user.
    const head = await store.peek(FLUSH_CHUNK_SIZE);
    if (!head || head.chunk.length === 0) return;
    const { owner, chunk } = head;

    // Fetch the token per chunk: a long backlog can outlive one access token.
    const token = await getAccessToken();
    if (!token) return; // Offline or signed out: keep the points for the next run.
    // The account may have changed since peek; never upload under another user.
    if (jwtSubject(token) !== owner) return;

    let status: number;
    try {
      const resp = await backgroundFetch(url, {
        method: "POST",
        headers: {
          ...appHeaders(),
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        // sentAt is taken per request, just before it goes out (C5 skew).
        body: JSON.stringify(batchBody(chunk)),
        timeoutMs: UPLOAD_TIMEOUT_MS,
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
    await store.remove(owner, chunk);
  }
}
