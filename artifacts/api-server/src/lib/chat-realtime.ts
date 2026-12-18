import { CHAT_PRESENCE_TTL_S, CHAT_PUSH_COALESCE_MS, coalesceAllows } from "./chat";
import { logger } from "./logger";
import { getRedis, getRedisPub } from "./redis";

/**
 * Part 26 realtime plumbing: the Redis channel a committed message or read is
 * published on, recipient presence (a live chat stream) and push coalescing.
 *
 * With REDIS_URL unset (local dev, a single instance) presence and coalescing
 * use in-process maps, which are exact for one process, and streams poll the
 * DB instead of subscribing. Every function here is best effort and never
 * throws: a Redis outage may cost a push or add an extra one, never a message.
 */

const REDIS_CONFIGURED = !!process.env.REDIS_URL;

export const chatChannel = (tripId: number) => `trip-chat:${tripId}`;
/** Published by the trip lifecycle (accept, cancel, complete, …); streams re-check the window on it. */
export const tripUpdatesChannel = (tripId: number) => `trip:updates:${tripId}`;
const presenceKey = (tripId: number, userId: string) => `chat-presence:${tripId}:${userId}`;
const pushKey = (tripId: number, userId: string) => `chat-push:${tripId}:${userId}`;

export type ChatChannelEvent =
  | { type: "message"; id: number; driverId: string }
  | { type: "read"; userId: string; lastReadId: number };

/** After commit only (rule 22). The payload carries ids, never message content. */
export async function publishChatEvent(tripId: number, event: ChatChannelEvent): Promise<void> {
  if (!REDIS_CONFIGURED) return;
  try {
    await getRedisPub().publish(chatChannel(tripId), JSON.stringify(event));
  } catch (err) {
    logger.warn({ err, tripId }, "Chat publish failed (streams fall back to their next check)");
  }
}

export function parseChatChannelEvent(raw: string): ChatChannelEvent | null {
  try {
    const value = JSON.parse(raw) as Partial<Record<string, unknown>>;
    if (value.type === "message" && typeof value.id === "number" && typeof value.driverId === "string") {
      return { type: "message", id: value.id, driverId: value.driverId };
    }
    if (value.type === "read" && typeof value.userId === "string" && typeof value.lastReadId === "number") {
      return { type: "read", userId: value.userId, lastReadId: value.lastReadId };
    }
  } catch {
    // fall through
  }
  return null;
}

// --- In-process fallback ------------------------------------------------------

const MEMORY_PRUNE_AT = 5_000;
const memoryPresence = new Map<string, { streamId: string; expiresAt: number }>();
const memoryLastPush = new Map<string, number>();

function pruneMemory(now: number): void {
  if (memoryPresence.size > MEMORY_PRUNE_AT) {
    for (const [key, entry] of memoryPresence) if (entry.expiresAt <= now) memoryPresence.delete(key);
  }
  if (memoryLastPush.size > MEMORY_PRUNE_AT) {
    for (const [key, at] of memoryLastPush) if (coalesceAllows(at, now)) memoryLastPush.delete(key);
  }
}

// --- Presence -----------------------------------------------------------------

/**
 * Marks `userId` as having a live chat stream for the trip (TTL 40 s). The
 * stream calls it on open and on every 25 s ping. The value is the stream's
 * id, so closing one device's stream never clears another device's mark.
 */
export async function markChatPresent(tripId: number, userId: string, streamId: string): Promise<void> {
  if (!REDIS_CONFIGURED) {
    const now = Date.now();
    pruneMemory(now);
    memoryPresence.set(presenceKey(tripId, userId), { streamId, expiresAt: now + CHAT_PRESENCE_TTL_S * 1000 });
    return;
  }
  try {
    await getRedis().set(presenceKey(tripId, userId), streamId, "EX", CHAT_PRESENCE_TTL_S);
  } catch (err) {
    logger.warn({ err, tripId }, "Chat presence refresh failed");
  }
}

// Deletes the key only if it still holds this stream's id.
const CLEAR_IF_OWNED = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

export async function clearChatPresence(tripId: number, userId: string, streamId: string): Promise<void> {
  if (!REDIS_CONFIGURED) {
    const key = presenceKey(tripId, userId);
    if (memoryPresence.get(key)?.streamId === streamId) memoryPresence.delete(key);
    return;
  }
  try {
    await getRedis().eval(CLEAR_IF_OWNED, 1, presenceKey(tripId, userId), streamId);
  } catch (err) {
    logger.warn({ err, tripId }, "Chat presence clear failed (expires on its own)");
  }
}

/** Unknown (Redis down) counts as absent: a spare push beats a missed message. */
export async function isChatPresent(tripId: number, userId: string): Promise<boolean> {
  if (!REDIS_CONFIGURED) {
    const entry = memoryPresence.get(presenceKey(tripId, userId));
    return entry != null && entry.expiresAt > Date.now();
  }
  try {
    return (await getRedis().exists(presenceKey(tripId, userId))) === 1;
  } catch (err) {
    logger.warn({ err, tripId }, "Chat presence check failed");
    return false;
  }
}

// --- Push coalescing ----------------------------------------------------------

/**
 * Claims the recipient's push slot for this trip: true at most once per 20 s.
 * Atomic across instances (SET NX PX). Redis down: allow (the per-minute send
 * limit still bounds pushes).
 */
export async function claimChatPushSlot(tripId: number, userId: string): Promise<boolean> {
  if (!REDIS_CONFIGURED) {
    const now = Date.now();
    pruneMemory(now);
    const key = pushKey(tripId, userId);
    if (!coalesceAllows(memoryLastPush.get(key) ?? null, now)) return false;
    memoryLastPush.set(key, now);
    return true;
  }
  try {
    const result = await getRedis().set(pushKey(tripId, userId), "1", "PX", CHAT_PUSH_COALESCE_MS, "NX");
    return result === "OK";
  } catch (err) {
    logger.warn({ err, tripId }, "Chat push slot check failed");
    return true;
  }
}

/** Test hook: forget the in-process presence and push marks. */
export function resetChatMemoryState(): void {
  memoryPresence.clear();
  memoryLastPush.clear();
}
