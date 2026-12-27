/**
 * The trip chat outbox engine (Part 26): the saved queue of messages the
 * server has not confirmed yet, and the sender that drains it.
 *
 * Plain TypeScript with every side effect injected (storage, the send call,
 * the access token, connectivity, the chat cache, timers), so the sequencing
 * is unit tested with node:test. lib/chat-outbox.ts wires it to AsyncStorage,
 * the generated client, React Query and React.
 *
 * The sender is (re)started by every event that can make a message sendable:
 * the saved queue finished loading, the owner was set (always, even when the
 * queue did not change: review C1), back online, back in the foreground, a
 * message queued or retried, a send finished, and a backoff timer firing.
 *
 * A photo has its own lane beside the other messages, and its file lives
 * exactly as long as its place in the queue: whatever takes the item out
 * (sent, discarded, signed out, a day old) deletes the file.
 */
import {
  OUTBOX_LANES,
  OUTBOX_STORAGE_VERSION,
  applySendFailure,
  closeTripOutbox,
  dropExpiredPhotos,
  droppedFiles,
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
  type ChatFailure,
  type ChatMessage,
  type ChatPatch,
  type OutboxItem,
  type OutboxKind,
  type OutboxLane,
} from "./chat-core";

export const OUTBOX_STORAGE_KEY = "moveapayao.chatOutbox.v1";
/** Pause when the session belongs to someone else than the outbox owner. */
export const OWNER_MISMATCH_PAUSE_MS = 5_000;

export interface OutboxStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface SendBody {
  clientMessageId: string;
  kind: OutboxKind;
  body: string | null;
  quickReplyCode: string | null;
  lat: number | null;
  lon: number | null;
  /** The photo's file, for kind "photo" only. */
  fileUri: string | null;
}

export interface OutboxEngineDeps<M extends ChatMessage = ChatMessage> {
  storage: OutboxStorage;
  /** Sends the text or the photo as `ownerId`, who wrote it; resolves with the server's message. */
  send(tripId: number, body: SendBody, ownerId: string): Promise<M>;
  /** The ride is this driver's and has not started. Asks the server; throws without an answer. */
  pickingUp(tripId: number, driverId: string): Promise<boolean>;
  getAccessToken(): Promise<string | null>;
  isOnline(): boolean;
  /** Applies a patch to the trip's cached chat (the echo, or the close). */
  patchCache(tripId: number, patch: ChatPatch<M>): void;
  /** Maps a failed send to a ChatFailure (classifyChatError). */
  classify(error: unknown): ChatFailure;
  newId(): string;
  now(): number;
  /** Deletes a photo file no item needs any more. */
  deleteFile(uri: string): void;
  /** At start and at sign-out: deletes every saved photo file except these. */
  sweepFiles(keep: readonly string[]): void;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
}

export type EnqueueResult =
  | { ok: true; clientMessageId: string }
  | { ok: false; reason: "duplicate" | "full" | "photos_full" | "signed_out" };

export type EnqueuePhotoResult = EnqueueResult | { ok: false; reason: "storage" | "not_wanted" };

export interface EnqueueInput {
  tripId: number;
  kind: OutboxKind;
  body?: string | null;
  quickReplyCode?: string | null;
  lat?: number | null;
  lon?: number | null;
  accuracyM?: number | null;
  fileUri?: string | null;
  photoWidth?: number | null;
  photoHeight?: number | null;
  /** When it is known already: a photo's file is named with it, a note for the driver is saved with it. */
  clientMessageId?: string;
  onlyDriverId?: string;
}

export function createOutboxEngine<M extends ChatMessage = ChatMessage>(deps: OutboxEngineDeps<M>) {
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));

  let items: OutboxItem[] = [];
  let owner: string | null = null;
  let loadPromise: Promise<void> | null = null;
  /** Bumped by clear(): a load that started before it must not bring items back (review m1). */
  let generation = 0;
  let writeChain: Promise<void> = Promise.resolve();
  const listeners = new Set<() => void>();

  let running = false;
  let timer: unknown = null;
  const inFlight: Record<OutboxLane, boolean> = { message: false, photo: false };
  let pausedUntil = 0;

  const emit = () => listeners.forEach((l) => l());

  const persist = () => {
    const saved = persistableOutbox(items, deps.now());
    writeChain = writeChain
      .then(() =>
        saved.length > 0
          ? deps.storage.setItem(OUTBOX_STORAGE_KEY, JSON.stringify({ v: OUTBOX_STORAGE_VERSION, items: saved }))
          : deps.storage.removeItem(OUTBOX_STORAGE_KEY),
      )
      .catch(() => undefined);
  };

  const cancelTimer = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };

  /** Starts the next send of each lane that is free, or schedules a wake-up. */
  const kick = (): void => {
    cancelTimer();
    const fresh = dropExpiredPhotos(items, deps.now());
    if (fresh !== items) {
      update(() => fresh); // comes back here
      return;
    }
    if (!running || !owner || !deps.isOnline()) return;
    const now = deps.now();
    if (now < pausedUntil) {
      timer = setTimer(kick, pausedUntil - now);
      return;
    }
    let waitMs = Infinity;
    for (const lane of OUTBOX_LANES) {
      if (inFlight[lane]) continue;
      const next = nextDue(items, owner, now, lane);
      if (!next) continue;
      if ("waitMs" in next) waitMs = Math.min(waitMs, next.waitMs);
      else void sendOne(lane, next.item);
    }
    if (waitMs < Infinity) timer = setTimer(kick, Math.max(250, waitMs));
  };

  const update = (change: (current: OutboxItem[]) => OutboxItem[]): void => {
    const next = change(items);
    if (next !== items) {
      const gone = droppedFiles(items, next);
      items = next;
      persist();
      emit();
      gone.forEach(deps.deleteFile);
    }
    // Always: a caller's event may have made a message sendable even when
    // the queue itself did not change (review C1).
    kick();
  };

  const sendOne = async (lane: OutboxLane, item: OutboxItem): Promise<void> => {
    inFlight[lane] = true;
    const gen = generation;
    try {
      // Never send one user's message under another account.
      const token = await deps.getAccessToken();
      if (gen !== generation) return;
      if (!token) {
        update((c) => applySendFailure(c, item.clientMessageId, { kind: "network" }, deps.now()));
        return;
      }
      if (jwtSubject(token) !== item.ownerId) {
        // The account changed under us: the new owner, once set, drops this
        // user's messages. Re-check every few seconds until then.
        pausedUntil = deps.now() + OWNER_MISMATCH_PAUSE_MS;
        return;
      }
      const body: SendBody = {
        clientMessageId: item.clientMessageId,
        kind: item.kind,
        body: item.kind === "text" ? item.body : null,
        quickReplyCode: item.kind === "quick_reply" ? item.quickReplyCode : null,
        lat: item.kind === "location" ? item.lat : null,
        lon: item.kind === "location" ? item.lon : null,
        fileUri: item.kind === "photo" ? item.fileUri : null,
      };
      if (item.onlyDriverId !== undefined) {
        const wanted = await deps.pickingUp(item.tripId, item.onlyDriverId);
        // Taken back or signed out meanwhile.
        if (!items.some((i) => i.clientMessageId === item.clientMessageId)) return;
        if (!wanted) {
          update((c) => removeItem(c, item.clientMessageId));
          return;
        }
      }
      const message = await deps.send(item.tripId, body, item.ownerId);
      if (gen !== generation) return; // signed out meanwhile: keep nothing
      deps.patchCache(item.tripId, { messages: [message] });
      update((c) => markSent(c, item.clientMessageId));
    } catch (error) {
      const failure = deps.classify(error);
      if (gen !== generation) return;
      if (failure.kind === "closed") {
        deps.patchCache(item.tripId, { closed: { reason: failure.reason, closesAt: null } });
      }
      update((c) => applySendFailure(c, item.clientMessageId, failure, deps.now()));
    } finally {
      inFlight[lane] = false;
      kick();
    }
  };

  const enqueueItem = (input: EnqueueInput): EnqueueResult => {
    if (!owner) return { ok: false, reason: "signed_out" };
    const item = newOutboxItem({
      ...input,
      ownerId: owner,
      clientMessageId: input.clientMessageId ?? deps.newId(),
      nowMs: deps.now(),
    });
    const result = enqueue(items, item);
    if (!result.ok) return result;
    update(() => result.items);
    return { ok: true, clientMessageId: item.clientMessageId };
  };

  return {
    getItems: (): readonly OutboxItem[] => items,
    getOwner: (): string | null => owner,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Loads the saved queue once; messages queued before it finishes are kept. */
    load(): Promise<void> {
      if (loadPromise) return loadPromise;
      const gen = generation;
      loadPromise = deps.storage
        .getItem(OUTBOX_STORAGE_KEY)
        .then((raw) => {
          if (gen !== generation) return; // cleared meanwhile (explicit sign-out)
          let stored: OutboxItem[] = [];
          try {
            stored = parseStoredOutbox(raw ? JSON.parse(raw) : null);
          } catch {
            stored = [];
          }
          update((current) => {
            const known = new Set(current.map((i) => i.clientMessageId));
            let merged = [...stored.filter((i) => !known.has(i.clientMessageId)), ...current];
            if (owner) merged = retainOwner(merged, owner);
            return merged;
          });
          deps.sweepFiles(items.flatMap((i) => i.fileUri ?? []));
        })
        .catch(() => undefined);
      return loadPromise;
    },

    /**
     * The signed-in user, or null while signed out (messages kept, not sent).
     * A different user drops the previous user's messages. Always restarts
     * the sender when an owner is set.
     */
    setOwner(ownerId: string | null): void {
      if (ownerId !== owner) pausedUntil = 0;
      owner = ownerId;
      if (!ownerId) {
        cancelTimer();
        return;
      }
      update((current) => {
        const kept = retainOwner(current, ownerId);
        return kept.length === current.length ? current : kept;
      });
    },

    /** Explicit sign-out: forget every unsent message, including a load still running. */
    clear(): void {
      generation++;
      loadPromise = null;
      droppedFiles(items, []).forEach(deps.deleteFile);
      deps.sweepFiles([]); // also photos of a list that was not read yet
      items = [];
      owner = null;
      pausedUntil = 0;
      cancelTimer();
      writeChain = writeChain.then(() => deps.storage.removeItem(OUTBOX_STORAGE_KEY)).catch(() => undefined);
      emit();
    },

    /** The sender runs between start() and stop() (the root layout's lifetime). */
    start(): void {
      running = true;
      kick();
    },
    stop(): void {
      running = false;
      cancelTimer();
    },

    /** Back online: everything pending is due now. */
    online(): void {
      update((current) => resumeNow(current, deps.now()));
    },
    /** Back in the foreground: re-check (a timer may have been frozen). */
    foreground(): void {
      kick();
    },

    enqueue: enqueueItem,

    /**
     * Queues a photo once `store` has put its file where it outlives the app.
     * `wanted` is asked again after that: the passenger may have tapped Cancel
     * meanwhile. A photo that is not queued leaves no file.
     */
    async enqueuePhoto(input: {
      tripId: number;
      width: number;
      height: number;
      store(clientMessageId: string): Promise<string>;
      wanted(): boolean;
      /** Whose photo it is: somebody else may have signed in since "Send photo". */
      ownerId: string | null;
    }): Promise<EnqueuePhotoResult> {
      if (!owner || owner !== input.ownerId) return { ok: false, reason: "signed_out" };
      if (!input.wanted()) return { ok: false, reason: "not_wanted" };
      const by = owner;
      const gen = generation;
      const clientMessageId = deps.newId();
      let fileUri: string;
      try {
        fileUri = await input.store(clientMessageId);
      } catch {
        return { ok: false, reason: "storage" };
      }
      const add = (): EnqueuePhotoResult => {
        if (owner !== by || gen !== generation) return { ok: false, reason: "signed_out" };
        if (!input.wanted()) return { ok: false, reason: "not_wanted" };
        const { tripId, width: photoWidth, height: photoHeight } = input;
        return enqueueItem({ tripId, kind: "photo", fileUri, photoWidth, photoHeight, clientMessageId });
      };
      const result = add();
      if (!result.ok) deps.deleteFile(fileUri);
      return result;
    },

    retry(clientMessageId: string): void {
      update((current) => retryItem(current, clientMessageId, deps.now()));
    },

    discard(clientMessageId: string): void {
      update((current) => removeItem(current, clientMessageId));
    },

    closeTrip(tripId: number, failure: "closed" | "forbidden", detail: string | null): void {
      update((current) =>
        current.some((i) => i.tripId === tripId && i.status === "pending")
          ? closeTripOutbox(current, tripId, failure, detail)
          : current,
      );
    },

    reconcile(messages: readonly ChatMessage[]): void {
      update((current) => {
        const next = reconcileOutbox(current, messages);
        return next.length === current.length ? current : next;
      });
    },

    /** Resolves once queued storage writes are done. */
    flushWrites: (): Promise<void> => writeChain,
  };
}

export type OutboxEngine = ReturnType<typeof createOutboxEngine>;
