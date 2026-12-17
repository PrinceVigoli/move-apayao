import { useEffect, useSyncExternalStore } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { onlineManager, useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  getListTripMessagesQueryKey,
  sendTripMessage,
  type TripChatMessage,
  type TripChatQuickReplyCode,
} from "@workspace/api-client-react";
import { getAccessToken } from "@/lib/session";
import { uuidV4 } from "@/lib/cancel-reasons";
import {
  OUTBOX_STORAGE_VERSION,
  applyChatPatch,
  applySendFailure,
  classifyChatError,
  closeTripOutbox,
  enqueue,
  jwtSubject,
  markSent,
  newOutboxItem,
  nextDue,
  parseStoredOutbox,
  persistableOutbox,
  reconcileOutbox,
  removeItem,
  resumeNow,
  retainOwner,
  retryItem,
  type ChatMessage,
  type ChatSnapshot,
  type OutboxItem,
  type OutboxKind,
} from "@/lib/chat-core";

/**
 * The trip chat outbox (Part 26): messages the passenger wrote that the
 * server has not confirmed yet.
 *
 * - Saved in AsyncStorage, each message stamped with its owner and trip and
 *   carrying its own clientMessageId, so a retry after an app restart is the
 *   same request (the server answers a replay with 200).
 * - Sent one at a time, each trip's oldest first, with backoff (2, 4, 8 …
 *   60 s) while online, and at once when the device comes back online.
 * - Only ever sent as its owner: the sender checks the access token's subject.
 *   A different user signing in drops the previous user's messages. An
 *   explicit sign-out clears the outbox; an involuntary one keeps it (rule 18).
 * - On 409 CHAT_CLOSED (or 403) every pending message of the trip is marked
 *   failed; those are never saved, so they are dropped on the next launch.
 *
 * The rules themselves are pure and tested in lib/chat-core.ts.
 */

const STORAGE_KEY = "moveapayao.chatOutbox.v1";

export type ChatCache = ChatSnapshot<TripChatMessage>;

let items: OutboxItem[] = [];
let owner: string | null = null;
let loadPromise: Promise<void> | null = null;
let writeChain: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();

// Sender state.
let client: QueryClient | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let inFlight = false;
/** Set when the session belongs to someone else than the outbox owner. */
let pausedUntil = 0;
const OWNER_MISMATCH_PAUSE_MS = 5_000;

function emit(): void {
  listeners.forEach((l) => l());
}

function persist(): void {
  const saved = persistableOutbox(items, Date.now());
  writeChain = writeChain
    .then(() =>
      saved.length > 0
        ? AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ v: OUTBOX_STORAGE_VERSION, items: saved }))
        : AsyncStorage.removeItem(STORAGE_KEY),
    )
    .catch(() => undefined);
}

function update(change: (current: OutboxItem[]) => OutboxItem[]): void {
  const next = change(items);
  if (next === items) return;
  items = next;
  persist();
  emit();
  kick();
}

/** Loads the saved outbox once (messages added before it finishes are kept). */
export function loadChatOutbox(): Promise<void> {
  loadPromise ??= AsyncStorage.getItem(STORAGE_KEY)
    .then((raw) => {
      let stored: OutboxItem[] = [];
      try {
        stored = parseStoredOutbox(raw ? JSON.parse(raw) : null);
      } catch {
        stored = [];
      }
      const known = new Set(items.map((i) => i.clientMessageId));
      items = [...stored.filter((i) => !known.has(i.clientMessageId)), ...items];
      if (owner) items = retainOwner(items, owner);
      persist();
      emit();
      kick();
    })
    .catch(() => undefined);
  return loadPromise;
}

/** The signed-in user (null while signed out: messages are kept but not sent). */
export function setChatOutboxOwner(ownerId: string | null): void {
  if (ownerId !== owner) pausedUntil = 0;
  owner = ownerId;
  if (ownerId) update((current) => {
    const kept = retainOwner(current, ownerId);
    return kept.length === current.length ? current : kept;
  });
  else kick();
}

/** Explicit sign-out: forget every unsent message. */
export function clearChatOutbox(): void {
  items = [];
  owner = null;
  if (timer) clearTimeout(timer);
  timer = null;
  writeChain = writeChain.then(() => AsyncStorage.removeItem(STORAGE_KEY)).catch(() => undefined);
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Every outbox message (filter with tripOutbox). */
export function useChatOutbox(): readonly OutboxItem[] {
  return useSyncExternalStore(subscribe, () => items, () => items);
}

export type EnqueueResult = { ok: true; clientMessageId: string } | { ok: false; reason: "duplicate" | "full" | "signed_out" };

/** Queues a message; it is sent as soon as possible. */
export function enqueueChatMessage(input: {
  tripId: number;
  kind: OutboxKind;
  body?: string | null;
  quickReplyCode?: string | null;
  lat?: number | null;
  lon?: number | null;
  accuracyM?: number | null;
}): EnqueueResult {
  if (!owner) return { ok: false, reason: "signed_out" };
  const item = newOutboxItem({ ...input, ownerId: owner, clientMessageId: uuidV4(), nowMs: Date.now() });
  const result = enqueue(items, item);
  if (!result.ok) return result;
  update(() => result.items);
  return { ok: true, clientMessageId: item.clientMessageId };
}

/** "Tap to retry" on a message that gave up. */
export function retryChatMessage(clientMessageId: string): void {
  update((current) => retryItem(current, clientMessageId, Date.now()));
}

/** Deletes an unsent message. */
export function discardChatMessage(clientMessageId: string): void {
  update((current) => removeItem(current, clientMessageId));
}

/** The chat became read-only: its pending messages fail with the reason. */
export function closeChatOutboxTrip(tripId: number, failure: "closed" | "forbidden", detail: string | null): void {
  update((current) => {
    if (!current.some((i) => i.tripId === tripId && i.status === "pending")) return current;
    return closeTripOutbox(current, tripId, failure, detail);
  });
}

/** Drops messages whose server echo arrived another way (the stream or a poll). */
export function reconcileChatOutbox(messages: readonly ChatMessage[]): void {
  update((current) => {
    const next = reconcileOutbox(current, messages);
    return next.length === current.length ? current : next;
  });
}

// --- Sender -------------------------------------------------------------------

function kick(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (!client || inFlight || !owner || !onlineManager.isOnline()) return;
  const now = Date.now();
  if (now < pausedUntil) {
    timer = setTimeout(kick, pausedUntil - now);
    return;
  }
  const next = nextDue(items, owner, now);
  if (!next) return;
  if ("waitMs" in next) {
    timer = setTimeout(kick, Math.max(250, next.waitMs));
    return;
  }
  void sendOne(next.item);
}

async function sendOne(item: OutboxItem): Promise<void> {
  inFlight = true;
  try {
    // Never send one user's message under another account.
    const token = await getAccessToken();
    if (!token) {
      update((current) => applySendFailure(current, item.clientMessageId, { kind: "network" }, Date.now()));
      return;
    }
    if (jwtSubject(token) !== item.ownerId) {
      // The account changed under us: wait for the new owner to be set
      // (which drops this user's messages) instead of sending.
      pausedUntil = Date.now() + OWNER_MISMATCH_PAUSE_MS;
      return;
    }
    const { message } = await sendTripMessage(item.tripId, {
      clientMessageId: item.clientMessageId,
      kind: item.kind,
      body: item.kind === "text" ? item.body : null,
      quickReplyCode: item.kind === "quick_reply" ? (item.quickReplyCode as TripChatQuickReplyCode) : null,
      lat: item.kind === "location" ? item.lat : null,
      lon: item.kind === "location" ? item.lon : null,
    });
    client?.setQueryData<ChatCache>(getListTripMessagesQueryKey(item.tripId), (old) =>
      applyChatPatch(old, { messages: [message] }),
    );
    update((current) => markSent(current, item.clientMessageId));
  } catch (error) {
    const failure = classifyChatError(error);
    update((current) => applySendFailure(current, item.clientMessageId, failure, Date.now()));
    if (failure.kind === "closed") {
      client?.setQueryData<ChatCache>(getListTripMessagesQueryKey(item.tripId), (old) =>
        applyChatPatch(old, { closed: { reason: failure.reason, closesAt: null } }),
      );
    }
  } finally {
    inFlight = false;
    kick();
  }
}

/**
 * Runs the sender for the signed-in passenger (mounted once, in the root
 * layout). `ownerId` is the signed-in user's id, or null while signed out.
 */
export function useChatOutboxRunner(ownerId: string | null): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    client = queryClient;
    void loadChatOutbox();
    // Back online: everything pending goes now.
    const unsubscribe = onlineManager.subscribe((online) => {
      if (online) update((current) => resumeNow(current, Date.now()));
    });
    return () => {
      unsubscribe();
      client = null;
      if (timer) clearTimeout(timer);
      timer = null;
    };
  }, [queryClient]);

  useEffect(() => {
    setChatOutboxOwner(ownerId);
  }, [ownerId]);
}
