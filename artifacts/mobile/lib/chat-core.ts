/**
 * Trip chat state rules (Part 26) for the passenger app: the outbox, merging
 * and ordering, the read pointer, error classification and the composer.
 *
 * Plain TypeScript with no React Native imports so it can be unit tested with
 * node:test. The React side lives in lib/chat-outbox.ts (storage and sender)
 * and hooks/useTripChat.ts (cache, stream and polling).
 */
import {
  FORBIDDEN_TEXT,
  LOADING_TEXT,
  OFFLINE_TEXT,
  OUTBOX_FULL_TEXT,
  PHOTOS_WAITING_TEXT,
  PHOTO_INVALID_TEXT,
  PHOTO_LIMIT_TEXT,
  PHOTO_NOT_YET_TEXT,
  PHOTO_TOO_LARGE_TEXT,
  PHOTO_TYPE_TEXT,
  SAVED_TEXT,
  TRIP_LIMIT_TEXT,
  CHAR_LIMIT_OVER_TEXT,
  CHAR_LIMIT_REACHED_TEXT,
  SEND_AGAIN_TEXT,
  charactersLeftText,
  closedReasonText,
  rateLimitedAnnouncement,
  rateLimitedText,
} from "./chat-copy";

export const CHAT_BODY_MAX_CHARS = 500;
/** The client's safety-net poll while the chat screen is open (Part 26). */
export const CHAT_POLL_MS = 15_000;
export const CHAT_PAGE_SIZE = 50;

export const OUTBOX_RETRY_BASE_MS = 2_000;
export const OUTBOX_RETRY_MAX_MS = 60_000;
/** Automatic attempts before a message shows "Not sent — tap to retry" (about 4 minutes). */
export const OUTBOX_MAX_AUTO_ATTEMPTS = 8;
/** Unsent messages per trip; the server allows 20 a minute anyway. */
export const OUTBOX_MAX_PER_TRIP = 20;
/** Photos waiting per trip. */
export const MAX_WAITING_PHOTOS = 3;
/** A chat lasts the trip plus 30 minutes: anything older is dropped from the device. */
export const OUTBOX_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Wait after a 429 that carries no usable `retryAfter`. */
export const RATE_LIMIT_FALLBACK_MS = 30_000;

const STREAM_RETRY_BASE_MS = 3_000;
const STREAM_RETRY_MAX_MS = 30_000;

// --- Messages -----------------------------------------------------------------

/** The fields the app uses from the API's TripChatMessage. */
export interface ChatMessage {
  id: number;
  tripId: number;
  driverId: string;
  senderRole: string;
  mine: boolean;
  kind: string;
  body: string | null;
  quickReplyCode: string | null;
  lat: number | null;
  lon: number | null;
  /** Set when the message is a photo. Look at this before `kind`, which says "text". */
  photo?: { width: number; height: number } | null;
  clientMessageId: string | null;
  createdAt: string;
}

/** The API's TripChatMessagesResponse, as kept in the query cache. */
export interface ChatSnapshot<M extends ChatMessage = ChatMessage> {
  messages: M[];
  myLastReadId: number;
  otherLastReadId: number;
  chatOpen: boolean;
  /** Missing on a server that takes no photos (lib/old-server.ts). */
  photosAllowed?: boolean;
  closesAt: string | null;
  closedReason: string | null;
}

/** Reasons a chat never reopens from. `not_started` opens when the driver accepts. */
const FINAL_CLOSED = new Set(["cancelled", "expired", "reassigned"]);

/** Union by id (the later copy wins, e.g. a message removed by account deletion), sorted by id. */
export function mergeMessages<M extends ChatMessage>(current: readonly M[], incoming: readonly M[]): M[] {
  const byId = new Map<number, M>();
  for (const m of current) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

export function newestId(messages: readonly ChatMessage[]): number {
  let max = 0;
  for (const m of messages) if (m.id > max) max = m.id;
  return max;
}

/**
 * Merges a fresh response into the cached one: messages are unioned (pages
 * loaded with "Load earlier" stay), read cursors only move forward, and the
 * open/closed state comes from the fresh response, except that a chat that
 * closed for good never reopens from a response that left the server earlier.
 */
export function mergeChatSnapshot<M extends ChatMessage>(
  old: ChatSnapshot<M> | undefined,
  fresh: ChatSnapshot<M>,
): ChatSnapshot<M> {
  if (!old) return fresh;
  const closedForGood = !old.chatOpen && old.closedReason !== null && FINAL_CLOSED.has(old.closedReason);
  return {
    messages: mergeMessages(old.messages, fresh.messages),
    myLastReadId: Math.max(old.myLastReadId, fresh.myLastReadId),
    otherLastReadId: Math.max(old.otherLastReadId, fresh.otherLastReadId),
    chatOpen: closedForGood ? false : fresh.chatOpen,
    ...(fresh.photosAllowed === undefined ? {} : { photosAllowed: fresh.photosAllowed }),
    closesAt: fresh.closesAt ?? old.closesAt,
    closedReason: closedForGood ? old.closedReason : fresh.closedReason,
  };
}

export interface ChatPatch<M extends ChatMessage = ChatMessage> {
  messages?: readonly M[];
  myLastReadId?: number;
  otherLastReadId?: number;
  closed?: { reason: string | null; closesAt: string | null };
}

/** Applies stream events, a send echo or a read to the cached snapshot (if any). */
export function applyChatPatch<M extends ChatMessage>(
  old: ChatSnapshot<M> | undefined,
  patch: ChatPatch<M>,
): ChatSnapshot<M> | undefined {
  if (!old) return undefined;
  return {
    ...old,
    messages: patch.messages ? mergeMessages(old.messages, patch.messages) : old.messages,
    myLastReadId: Math.max(old.myLastReadId, patch.myLastReadId ?? 0),
    otherLastReadId: Math.max(old.otherLastReadId, patch.otherLastReadId ?? 0),
    chatOpen: patch.closed ? false : old.chatOpen,
    closedReason: patch.closed ? patch.closed.reason : old.closedReason,
    closesAt: patch.closed ? (patch.closed.closesAt ?? old.closesAt) : old.closesAt,
  };
}

/** My newest message the other side has read: "Seen" goes under it. */
export function seenMarkerId(messages: readonly ChatMessage[], otherLastReadId: number): number | null {
  let seen: number | null = null;
  for (const m of messages) if (m.mine && m.id <= otherLastReadId && (seen === null || m.id > seen)) seen = m.id;
  return seen;
}

/** Messages from the other side past my read cursor (removed ones don't count). */
export function unreadCount(messages: readonly ChatMessage[], myLastReadId: number): number {
  let n = 0;
  for (const m of messages) if (!m.mine && m.kind !== "deleted" && m.id > myLastReadId) n++;
  return n;
}

/**
 * The read cursor to send while the chat is visible, or null. Only when a
 * message from the other side is past both the server's cursor and the
 * highest value already sent, so the pointer only ever moves forward.
 */
export function readPointerToSend(input: {
  messages: readonly ChatMessage[];
  serverMyLastReadId: number;
  sentMax: number;
}): number | null {
  const floor = Math.max(input.serverMyLastReadId, input.sentMax);
  let newestOther = 0;
  for (const m of input.messages) if (!m.mine && m.id > newestOther) newestOther = m.id;
  if (newestOther <= floor) return null;
  return newestId(input.messages);
}

// --- Outbox -------------------------------------------------------------------

/** "photo" is only for this phone: the server's own kind of a photo is "text". */
export type OutboxKind = "text" | "quick_reply" | "location" | "photo";
/** Why a message is not being sent: only `gave_up` can be retried with a tap. */
export type OutboxFailure = "closed" | "forbidden" | "trip_limit" | "photo_limit" | "invalid" | "gave_up";
/** A slow photo must not hold back "I'm coming out now": each lane has its own turn. */
export type OutboxLane = "photo" | "message";
export const OUTBOX_LANES: readonly OutboxLane[] = ["message", "photo"];
const laneOf = (item: Pick<OutboxItem, "kind">): OutboxLane => (item.kind === "photo" ? "photo" : "message");

export interface OutboxItem {
  clientMessageId: string;
  /** The user who wrote it; never sent under another account (rule 18). */
  ownerId: string;
  tripId: number;
  kind: OutboxKind;
  body: string | null;
  quickReplyCode: string | null;
  lat: number | null;
  lon: number | null;
  /** The fix's accuracy when a location was shared (shown locally; the API has no field). */
  accuracyM: number | null;
  /** The photo's file on this phone; it goes when the item goes. */
  fileUri: string | null;
  photoWidth: number | null;
  photoHeight: number | null;
  createdAtMs: number;
  attempts: number;
  nextAttemptAtMs: number;
  status: "pending" | "failed";
  failure: OutboxFailure | null;
  /** The server's message (`invalid`) or the closed reason (`closed`). */
  failureMessage: string | null;
  lastError: "network" | "rate_limited" | null;
  /**
   * Set: it is for this driver only, and only until the ride starts. That is
   * asked again right before it is sent, however long it waited for signal.
   */
  onlyDriverId?: string;
}

export function newOutboxItem(input: {
  ownerId: string;
  tripId: number;
  kind: OutboxKind;
  clientMessageId: string;
  nowMs: number;
  body?: string | null;
  quickReplyCode?: string | null;
  lat?: number | null;
  lon?: number | null;
  accuracyM?: number | null;
  fileUri?: string | null;
  photoWidth?: number | null;
  photoHeight?: number | null;
  onlyDriverId?: string;
}): OutboxItem {
  return {
    clientMessageId: input.clientMessageId.toLowerCase(),
    ownerId: input.ownerId,
    tripId: input.tripId,
    kind: input.kind,
    body: input.body ?? null,
    quickReplyCode: input.quickReplyCode ?? null,
    lat: input.lat ?? null,
    lon: input.lon ?? null,
    accuracyM: input.accuracyM ?? null,
    fileUri: input.fileUri ?? null,
    photoWidth: input.photoWidth ?? null,
    photoHeight: input.photoHeight ?? null,
    createdAtMs: input.nowMs,
    attempts: 0,
    nextAttemptAtMs: input.nowMs,
    status: "pending",
    failure: null,
    failureMessage: null,
    lastError: null,
    ...(input.onlyDriverId === undefined ? {} : { onlyDriverId: input.onlyDriverId }),
  };
}

const byCreation = (a: OutboxItem, b: OutboxItem) =>
  a.createdAtMs - b.createdAtMs || (a.clientMessageId < b.clientMessageId ? -1 : 1);

/** One owner's messages for one trip, oldest first. */
export function tripOutbox(items: readonly OutboxItem[], ownerId: string, tripId: number): OutboxItem[] {
  return items.filter((i) => i.ownerId === ownerId && i.tripId === tripId).sort(byCreation);
}

const waitingPhotos = (pending: readonly OutboxItem[]) => pending.filter((i) => i.kind === "photo").length;

export function enqueue(
  items: readonly OutboxItem[],
  item: OutboxItem,
): { ok: true; items: OutboxItem[] } | { ok: false; reason: "duplicate" | "full" | "photos_full" } {
  if (items.some((i) => i.clientMessageId === item.clientMessageId)) return { ok: false, reason: "duplicate" };
  const pending = tripOutbox(items, item.ownerId, item.tripId).filter((i) => i.status === "pending");
  if (pending.length >= OUTBOX_MAX_PER_TRIP) return { ok: false, reason: "full" };
  if (item.kind === "photo" && waitingPhotos(pending) >= MAX_WAITING_PHOTOS) return { ok: false, reason: "photos_full" };
  return { ok: true, items: [...items, item] };
}

/** Delay before the attempt after `attempts` failures: 2, 4, 8 … 60 s. */
export function retryDelayMs(attempts: number): number {
  const n = Math.max(1, Math.floor(attempts));
  return Math.min(OUTBOX_RETRY_MAX_MS, OUTBOX_RETRY_BASE_MS * 2 ** Math.min(n - 1, 16));
}

/**
 * The message to send next in a lane, or how long to wait. Each trip sends
 * its oldest pending message first and nothing else of that trip and lane until
 * it is done, so the server ids follow the order the passenger wrote them.
 * Failed messages are skipped. Null when nothing is pending.
 */
export function nextDue(
  items: readonly OutboxItem[],
  ownerId: string,
  nowMs: number,
  lane: OutboxLane = "message",
): { item: OutboxItem } | { waitMs: number } | null {
  const heads = new Map<number, OutboxItem>();
  for (const i of [...items].sort(byCreation)) {
    if (i.ownerId !== ownerId || i.status !== "pending" || laneOf(i) !== lane || heads.has(i.tripId)) continue;
    heads.set(i.tripId, i);
  }
  if (heads.size === 0) return null;
  const ordered = [...heads.values()].sort(byCreation);
  const due = ordered.find((i) => i.nextAttemptAtMs <= nowMs);
  if (due) return { item: due };
  return { waitMs: Math.min(...ordered.map((i) => i.nextAttemptAtMs - nowMs)) };
}

export function markSent(items: readonly OutboxItem[], clientMessageId: string): OutboxItem[] {
  return items.filter((i) => i.clientMessageId !== clientMessageId.toLowerCase());
}

export const removeItem = markSent;

/** Drops messages whose server echo is already in the chat (matched by clientMessageId). */
export function reconcileOutbox(items: readonly OutboxItem[], messages: readonly ChatMessage[]): OutboxItem[] {
  const echoed = new Set(
    messages.filter((m) => m.mine && m.clientMessageId).map((m) => m.clientMessageId!.toLowerCase()),
  );
  if (echoed.size === 0) return [...items];
  return items.filter((i) => !echoed.has(i.clientMessageId));
}

/** Marks every pending message of a trip failed (chat closed, or no longer on the trip). */
export function closeTripOutbox(
  items: readonly OutboxItem[],
  tripId: number,
  failure: "closed" | "forbidden",
  detail: string | null = null,
): OutboxItem[] {
  return items.map((i) =>
    i.tripId === tripId && i.status === "pending"
      ? { ...i, status: "failed" as const, failure, failureMessage: detail, lastError: null }
      : i,
  );
}

/** Applies a failed send of `clientMessageId` (see classifyChatError). */
export function applySendFailure(
  items: readonly OutboxItem[],
  clientMessageId: string,
  failure: ChatFailure,
  nowMs: number,
): OutboxItem[] {
  const id = clientMessageId.toLowerCase();
  const target = items.find((i) => i.clientMessageId === id);
  if (!target) return [...items];
  const tripId = target.tripId;
  // A server without the photo address: the chat itself is fine.
  if (target.kind === "photo" && failure.kind === "not_found") {
    return applySendFailure(items, id, { kind: "invalid", message: PHOTO_NOT_YET_TEXT }, nowMs);
  }
  switch (failure.kind) {
    case "closed":
      return closeTripOutbox(items, tripId, "closed", failure.reason);
    case "forbidden":
    case "not_found":
      return closeTripOutbox(items, tripId, "forbidden");
    case "trip_limit":
      return items.map((i) =>
        i.tripId === tripId && i.status === "pending"
          ? { ...i, status: "failed" as const, failure: "trip_limit" as const, lastError: null }
          : i,
      );
    case "photo_limit":
      return items.map((i) =>
        i.tripId === tripId && i.kind === "photo" && i.status === "pending"
          ? { ...i, status: "failed" as const, failure: "photo_limit" as const, lastError: null }
          : i,
      );
    case "rate_limited": {
      const until = nowMs + failure.retryAfterMs;
      return items.map((i) =>
        i.tripId === tripId && i.status === "pending"
          ? { ...i, nextAttemptAtMs: Math.max(i.nextAttemptAtMs, until), lastError: "rate_limited" as const }
          : i,
      );
    }
    case "invalid":
      return items.map((i) =>
        i.clientMessageId === id
          ? { ...i, status: "failed" as const, failure: "invalid" as const, failureMessage: failure.message, lastError: null }
          : i,
      );
    default: {
      // network, server, auth: back off, then give up to "tap to retry".
      const attempts = target.attempts + 1;
      return items.map((i) =>
        i.clientMessageId !== id
          ? i
          : attempts >= OUTBOX_MAX_AUTO_ATTEMPTS
            ? { ...i, attempts, status: "failed" as const, failure: "gave_up" as const, lastError: "network" as const }
            : { ...i, attempts, nextAttemptAtMs: nowMs + retryDelayMs(attempts), lastError: "network" as const },
      );
    }
  }
}

/** Back online: every pending message is due now (a server rate-limit wait still holds). */
export function resumeNow(items: readonly OutboxItem[], nowMs: number): OutboxItem[] {
  return items.map((i) =>
    i.status !== "pending" || (i.lastError === "rate_limited" && i.nextAttemptAtMs > nowMs)
      ? i
      : { ...i, nextAttemptAtMs: nowMs },
  );
}

/** "Tap to retry": only a message that gave up after the automatic attempts. The same list when it did not. */
export function retryItem(items: OutboxItem[], clientMessageId: string, nowMs: number): OutboxItem[] {
  const id = clientMessageId.toLowerCase();
  const gaveUp = (i: OutboxItem) => i.clientMessageId === id && i.status === "failed" && i.failure === "gave_up";
  if (!items.some(gaveUp)) return items;
  return items.map((i) =>
    gaveUp(i)
      ? { ...i, status: "pending" as const, failure: null, failureMessage: null, attempts: 0, nextAttemptAtMs: nowMs, lastError: null }
      : i,
  );
}

/** The user changed: drop every message written by someone else. */
export function retainOwner(items: readonly OutboxItem[], ownerId: string): OutboxItem[] {
  return items.filter((i) => i.ownerId === ownerId);
}

/** Unsent photos older than a day go, whatever their state. The same list when there are none. */
export function dropExpiredPhotos(items: OutboxItem[], nowMs: number): OutboxItem[] {
  const kept = items.filter((i) => i.kind !== "photo" || nowMs - i.createdAtMs <= OUTBOX_MAX_AGE_MS);
  return kept.length === items.length ? items : kept;
}

/** The photo files of items that are gone from the list. */
export function droppedFiles(before: readonly OutboxItem[], after: readonly OutboxItem[]): string[] {
  const kept = new Set(after.map((i) => i.fileUri));
  return before.flatMap((i) => (i.fileUri !== null && !kept.has(i.fileUri) ? [i.fileUri] : []));
}

/** What is saved on the device: pending and retryable messages under a day old. */
export function persistableOutbox(items: readonly OutboxItem[], nowMs: number): OutboxItem[] {
  return items.filter(
    (i) =>
      nowMs - i.createdAtMs <= OUTBOX_MAX_AGE_MS &&
      !(i.status === "failed" && (i.failure === "closed" || i.failure === "forbidden")),
  );
}

export const OUTBOX_STORAGE_VERSION = 1;

const KINDS = new Set(["text", "quick_reply", "location", "photo"]);
const FAILURES = new Set(["closed", "forbidden", "trip_limit", "photo_limit", "invalid", "gave_up"]);
const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isNumOrNull = (v: unknown) => v === null || isNum(v);
const isStrOrNull = (v: unknown) => v === null || isStr(v);

/** Items saved before photos existed have none of the photo fields. */
type PhotoFields = "fileUri" | "photoWidth" | "photoHeight";
type StoredItem = Omit<OutboxItem, PhotoFields> & Partial<Record<PhotoFields, unknown>>;

function isOutboxItem(v: unknown): v is StoredItem {
  if (!v || typeof v !== "object") return false;
  const i = v as Record<string, unknown>;
  return (
    isStr(i.clientMessageId) &&
    isStr(i.ownerId) &&
    isNum(i.tripId) &&
    isStr(i.kind) &&
    KINDS.has(i.kind) &&
    (i.kind !== "photo" || isStr(i.fileUri)) &&
    isStrOrNull(i.body) &&
    isStrOrNull(i.quickReplyCode) &&
    isNumOrNull(i.lat) &&
    isNumOrNull(i.lon) &&
    isNumOrNull(i.accuracyM) &&
    isNum(i.createdAtMs) &&
    isNum(i.attempts) &&
    isNum(i.nextAttemptAtMs) &&
    (i.status === "pending" || i.status === "failed") &&
    (i.failure === null || (isStr(i.failure) && FAILURES.has(i.failure))) &&
    isStrOrNull(i.failureMessage) &&
    (i.lastError === null || i.lastError === "network" || i.lastError === "rate_limited") &&
    (i.onlyDriverId === undefined || isStr(i.onlyDriverId))
  );
}

/** Reads the saved outbox, dropping anything malformed or from another version. */
export function parseStoredOutbox(raw: unknown): OutboxItem[] {
  if (!raw || typeof raw !== "object") return [];
  const stored = raw as { v?: unknown; items?: unknown };
  if (stored.v !== OUTBOX_STORAGE_VERSION || !Array.isArray(stored.items)) return [];
  return stored.items.filter(isOutboxItem).map((i) => ({
    ...i,
    fileUri: isStr(i.fileUri) ? i.fileUri : null,
    photoWidth: isNum(i.photoWidth) ? i.photoWidth : null,
    photoHeight: isNum(i.photoHeight) ? i.photoHeight : null,
  }));
}

// --- Timeline -----------------------------------------------------------------

export type TimelineRow<M extends ChatMessage = ChatMessage> =
  | { type: "divider"; key: string; label: string }
  | { type: "message"; key: string; message: M; seen: boolean }
  | { type: "pending"; key: string; item: OutboxItem };

export const NEW_DRIVER_DIVIDER = "New driver assigned";

/**
 * Rows for the chat screen: server messages by id (a divider where the driver
 * changed), then my unsent messages in the order I wrote them. A pending
 * message whose echo is already in the list is hidden, so nothing shows twice.
 */
export function buildTimeline<M extends ChatMessage>(
  snapshot: ChatSnapshot<M> | undefined,
  outbox: readonly OutboxItem[],
): TimelineRow<M>[] {
  const messages = snapshot ? mergeMessages<M>([], snapshot.messages) : [];
  const seen = seenMarkerId(messages, snapshot?.otherLastReadId ?? 0);
  const rows: TimelineRow<M>[] = [];
  let driver: string | null = null;
  for (const m of messages) {
    if (driver !== null && m.driverId !== driver) {
      rows.push({ type: "divider", key: `driver-${m.id}`, label: NEW_DRIVER_DIVIDER });
    }
    driver = m.driverId;
    rows.push({ type: "message", key: `m-${m.id}`, message: m, seen: m.id === seen });
  }
  for (const item of reconcileOutbox(outbox, messages).sort(byCreation)) {
    rows.push({ type: "pending", key: `p-${item.clientMessageId}`, item });
  }
  return rows;
}

// --- Errors -------------------------------------------------------------------

export type ChatFailure =
  | { kind: "closed"; reason: string | null }
  | { kind: "rate_limited"; retryAfterMs: number; fromServer: boolean }
  | { kind: "trip_limit" }
  | { kind: "photo_limit" }
  | { kind: "forbidden" }
  | { kind: "not_found" }
  | { kind: "invalid"; message: string | null }
  | { kind: "auth" }
  | { kind: "network" }
  | { kind: "server" };

const PHOTO_REFUSALS: Record<string, string> = {
  PHOTO_INVALID: PHOTO_INVALID_TEXT,
  PHOTO_TOO_LARGE: PHOTO_TOO_LARGE_TEXT,
  PHOTO_TYPE_UNSUPPORTED: PHOTO_TYPE_TEXT,
};

/** This chat is not for this person, now or later: no use in asking for it again. */
export function chatRefused(error: unknown): boolean {
  const { kind } = classifyChatError(error);
  return kind === "forbidden" || kind === "not_found";
}

const JUST_ASKED_MS = 5_000;

/**
 * Whether to ask at once when the ride's page is in front again after the
 * ride: its last answer said that the chat is open, and it is not of just now.
 */
export function chatAskOnReturn(
  query: { data: { chatOpen: boolean } | undefined; dataUpdatedAt: number; error: unknown },
  nowMs: number,
): boolean {
  if (!query.data?.chatOpen || chatRefused(query.error)) return false;
  const age = nowMs - query.dataUpdatedAt;
  return age < 0 || age >= JUST_ASKED_MS;
}

/**
 * One try has failed, and the chat has not come since the app was started. Not
 * `isError`: without messages React Query counts each new try as a first one,
 * so the page went back to "Loading" at every poll.
 */
export function chatLoadFailed(
  query: { failureCount: number; isFetchedAfterMount: boolean },
  latched: boolean,
): boolean {
  return !latched && (query.failureCount > 0 || query.isFetchedAfterMount);
}

/** Classifies a failed chat request (the generated client's ApiError carries status and data). */
export function classifyChatError(error: unknown): ChatFailure {
  const e = error as { status?: unknown; data?: unknown } | null | undefined;
  const status = typeof e?.status === "number" ? e.status : null;
  if (status === null || status === 0) return { kind: "network" };
  const data = (e?.data && typeof e.data === "object" ? e.data : {}) as {
    error?: unknown;
    code?: unknown;
    reason?: unknown;
    retryAfter?: unknown;
  };
  const code = typeof data.code === "string" ? data.code : null;
  const message = typeof data.error === "string" && data.error ? data.error : null;
  if (status === 409 && code === "CHAT_CLOSED") {
    return { kind: "closed", reason: typeof data.reason === "string" ? data.reason : null };
  }
  if (status === 429) {
    if (code === "CHAT_TRIP_LIMIT") return { kind: "trip_limit" };
    if (code === "CHAT_PHOTO_LIMIT") return { kind: "photo_limit" };
    const after = data.retryAfter;
    if (typeof after === "number" && Number.isFinite(after) && after > 0) {
      return { kind: "rate_limited", retryAfterMs: Math.ceil(after) * 1000, fromServer: true };
    }
    return { kind: "rate_limited", retryAfterMs: RATE_LIMIT_FALLBACK_MS, fromServer: false };
  }
  if (status === 401) return { kind: "auth" };
  if (status === 403) return { kind: "forbidden" };
  if (status === 404) return { kind: "not_found" };
  if (status === 408 || status >= 500) return { kind: "server" };
  // Only a photo can be too big; the proxy in front of the server says it without a code.
  if (status === 413) return { kind: "invalid", message: PHOTO_TOO_LARGE_TEXT };
  if (code !== null && Object.hasOwn(PHOTO_REFUSALS, code)) return { kind: "invalid", message: PHOTO_REFUSALS[code]! };
  return { kind: "invalid", message };
}

// --- Composer -----------------------------------------------------------------

export interface ComposerInput {
  /** The chat was fetched successfully this app session (rule 16). */
  latched: boolean;
  offline: boolean;
  /** The last try to fetch it failed, though the phone has a network. */
  loadFailed: boolean;
  /** The phone has messages of this chat to show. */
  saved: boolean;
  chatOpen: boolean;
  closedReason: string | null;
  /** A chat request answered 403: no longer on this trip. */
  forbidden: boolean;
  /** This trip's outbox (tripOutbox). */
  tripItems: readonly OutboxItem[];
  nowMs: number;
  text: string;
}

export interface ComposerState {
  mode: "loading" | "saved" | "open" | "closed";
  canType: boolean;
  canSend: boolean;
  canQuickReply: boolean;
  canShareLocation: boolean;
  canSendPhoto: boolean;
  /** Why no photo can be sent now, when `notice` does not say it. */
  photoNotice: string | null;
  notice: string | null;
  /** Seconds until rate-limited messages go out (0 when not rate limited). */
  rateLimitedSeconds: number;
  /** Characters left (code points). */
  remaining: number;
}

const codePoints = (s: string) => [...s].length;

export function composerState(input: ComposerInput): ComposerState {
  const remaining = CHAT_BODY_MAX_CHARS - codePoints(input.text.trim());
  const shut = (mode: ComposerState["mode"], notice: string | null): ComposerState => ({
    mode,
    canType: false,
    canSend: false,
    canQuickReply: false,
    canShareLocation: false,
    canSendPhoto: false,
    photoNotice: null,
    notice,
    rateLimitedSeconds: 0,
    remaining,
  });
  if (input.forbidden) return shut("closed", FORBIDDEN_TEXT);
  const closedItem = input.tripItems.find((i) => i.failure === "closed");
  if (input.latched && !input.chatOpen) return shut("closed", closedReasonText(input.closedReason));
  if (closedItem) return shut("closed", closedReasonText(closedItem.failureMessage));
  if (input.tripItems.some((i) => i.failure === "forbidden")) return shut("closed", FORBIDDEN_TEXT);
  if (!input.latched) {
    if (!input.offline && !input.loadFailed) return shut("loading", LOADING_TEXT);
    // With nothing saved the page itself says that the chat did not load.
    return shut("saved", input.saved ? SAVED_TEXT : null);
  }
  if (input.tripItems.some((i) => i.failure === "trip_limit")) {
    return { ...shut("open", TRIP_LIMIT_TEXT), canType: false };
  }
  const pending = input.tripItems.filter((i) => i.status === "pending");
  if (pending.length >= OUTBOX_MAX_PER_TRIP) {
    return { ...shut("open", OUTBOX_FULL_TEXT), canType: true };
  }
  const trimmed = input.text.trim();
  const textOk = trimmed.length > 0 && codePoints(trimmed) <= CHAT_BODY_MAX_CHARS;
  const limitedUntil = Math.max(
    0,
    ...pending.filter((i) => i.lastError === "rate_limited").map((i) => i.nextAttemptAtMs),
  );
  const rateLimitedSeconds =
    !input.offline && limitedUntil > input.nowMs ? Math.ceil((limitedUntil - input.nowMs) / 1000) : 0;
  const photoNotice = input.tripItems.some((i) => i.failure === "photo_limit")
    ? PHOTO_LIMIT_TEXT
    : waitingPhotos(pending) >= MAX_WAITING_PHOTOS
      ? PHOTOS_WAITING_TEXT
      : null;
  const notice = input.offline ? OFFLINE_TEXT : rateLimitedSeconds > 0 ? rateLimitedText(rateLimitedSeconds) : null;
  return {
    mode: "open",
    canType: true,
    canSend: textOk,
    canQuickReply: true,
    canShareLocation: true,
    canSendPhoto: photoNotice === null,
    photoNotice,
    notice,
    rateLimitedSeconds,
    remaining,
  };
}

/** Why the photo on the screen cannot go now, or null when it can. `allowed`: the server takes photos. */
export function photoBlockedText(
  composer: Pick<ComposerState, "canSendPhoto" | "photoNotice" | "notice">,
  allowed: boolean,
): string | null {
  if (composer.canSendPhoto) return allowed ? null : PHOTO_NOT_YET_TEXT;
  // Nothing of the chat on the phone: the page has a text for that, this sheet has not.
  return composer.photoNotice ?? composer.notice ?? PHOTO_NOT_YET_TEXT;
}

/**
 * What the screen reader should say when the composer notice changes, or
 * null. The visible rate-limit countdown ticks every second; it is spoken
 * once when it starts and once when it ends (review m3).
 */
export function noticeAnnouncement(
  prev: Pick<ComposerState, "notice" | "rateLimitedSeconds">,
  next: Pick<ComposerState, "notice" | "rateLimitedSeconds">,
): string | null {
  if (next.rateLimitedSeconds > 0) {
    return prev.rateLimitedSeconds > 0 ? null : rateLimitedAnnouncement(next.rateLimitedSeconds);
  }
  if (prev.rateLimitedSeconds > 0) return next.notice ?? SEND_AGAIN_TEXT;
  return next.notice && next.notice !== prev.notice ? next.notice : null;
}

/** Thresholds (characters left) at which the counter is spoken while typing. */
export const COUNTER_ANNOUNCE_AT = [50, 20] as const;

/**
 * What the screen reader should say about the character counter after an
 * edit, or null: only when crossing 50 and 20 left, the limit and going over
 * it (review m3), never on every keystroke.
 */
export function counterAnnouncement(prevRemaining: number, remaining: number): string | null {
  if (remaining < 0) return prevRemaining >= 0 ? CHAR_LIMIT_OVER_TEXT : null;
  if (remaining === 0) return prevRemaining !== 0 ? CHAR_LIMIT_REACHED_TEXT : null;
  const crossed = COUNTER_ANNOUNCE_AT.filter((t) => prevRemaining > t && remaining <= t);
  return crossed.length > 0 ? charactersLeftText(remaining) : null;
}

// --- Entry point --------------------------------------------------------------

/** Trip statuses where the chat is live: sending allowed (the server decides the rest). */
export const CHAT_ACTIVE_STATUSES: readonly string[] = ["accepted", "arrived", "in_progress"];
/** Ended trips: the chat shows while it is open (30 min after completion) or has history. */
const CHAT_ENDED_STATUSES: readonly string[] = ["completed", "cancelled"];
/** Statuses where the trip screen reads the chat (for the button and its unread badge). */
export const CHAT_QUERY_STATUSES: readonly string[] = [...CHAT_ACTIVE_STATUSES, ...CHAT_ENDED_STATUSES];

/**
 * Whether the trike trip screen shows the chat button. Never at the offer
 * stage (requested, matched), never without a driver. E-jeep reservations
 * have their own screen and no chat.
 */
export function chatEntryVisible(input: {
  status: string | null | undefined;
  hasDriver: boolean;
  messageCount: number;
  chatOpen: boolean;
}): boolean {
  if (!input.hasDriver || !input.status) return false;
  if (CHAT_ACTIVE_STATUSES.includes(input.status)) return true;
  if (CHAT_ENDED_STATUSES.includes(input.status)) return input.messageCount > 0 || input.chatOpen;
  return false;
}

// --- Stream -------------------------------------------------------------------

export type StreamOpenOutcome = "open" | "closed" | "reauth" | "forbidden" | "gone" | "retry";

/**
 * What the chat stream's HTTP status means. 204: the chat is already
 * read-only, never reconnect. 401: the two-minute ticket expired, get a new
 * one. 403/404: no longer on the trip, stop.
 */
export function streamOpenOutcome(status: number): StreamOpenOutcome {
  if (status === 200) return "open";
  if (status === 204) return "closed";
  if (status === 401) return "reauth";
  if (status === 403) return "forbidden";
  if (status === 404) return "gone";
  return "retry";
}

/** Delay before stream reconnect number `failures` + 1: 3 s, doubling to 30 s. */
export function reconnectDelayMs(failures: number): number {
  return Math.min(STREAM_RETRY_MAX_MS, STREAM_RETRY_BASE_MS * 2 ** Math.max(0, Math.min(failures, 10)));
}

// --- Push ---------------------------------------------------------------------

function positiveId(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Where tapping a push goes. A chat push (`{type:"trip_chat", tripId,
 * messageId}`) opens that trip's chat, a cancelled e-jeep trip
 * (`{type:"fixed_loop_cancelled", reservationId}`) the ticket, and an e-trike
 * wait that ended (`{type:"etrike_wait", routeId, waitId, status}`) its route;
 * any other push with a trip id opens the trip.
 */
export function notificationRoute(data: unknown): string | null {
  const d = (data && typeof data === "object" ? data : {}) as {
    type?: unknown;
    tripId?: unknown;
    reservationId?: unknown;
    routeId?: unknown;
  };
  if (d.type === "fixed_loop_cancelled") {
    // A server that does not say which ticket: the list of them.
    if (d.reservationId == null) return "/reservations";
    const reservationId = positiveId(d.reservationId);
    return reservationId === null ? null : `/reservation/${reservationId}`;
  }
  if (d.type === "etrike_wait") {
    const routeId = positiveId(d.routeId);
    return routeId === null ? null : `/etrike/${routeId}`;
  }
  const tripId = positiveId(d.tripId);
  if (tripId === null) return null;
  return d.type === "trip_chat" ? `/trip/${tripId}/chat` : `/trip/${tripId}`;
}

/** The trip a push is about (chat or status), or null. */
export function notificationTripId(data: unknown): number | null {
  const d = (data && typeof data === "object" ? data : {}) as { tripId?: unknown };
  return positiveId(d.tripId);
}

/** What is old after a push that is not about a trip: the e-trike wait, the e-jeep tickets, or nothing. */
export function notificationRefreshes(data: unknown): "wait" | "reservations" | null {
  const type = data && typeof data === "object" ? (data as { type?: unknown }).type : null;
  if (type === "etrike_wait") return "wait";
  return type === "fixed_loop_cancelled" ? "reservations" : null;
}

/**
 * Whether a push's screen is already the one in front. Opening it again
 * would stack a second copy of the same trip screen, and its close chevron
 * then only uncovers the identical copy underneath (phone test 2026-12-23).
 */
export function isRouteOnScreen(route: string, pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  const norm = (p: string) => p.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  return norm(route) === norm(pathname);
}

/** The trip of a chat push, or null for any other push. */
export function chatPushTripId(data: unknown): number | null {
  const d = (data && typeof data === "object" ? data : {}) as { type?: unknown; tripId?: unknown };
  return d.type === "trip_chat" ? positiveId(d.tripId) : null;
}

// --- Session ------------------------------------------------------------------

/** The `sub` of a JWT, unverified (used only to keep the outbox to its owner). */
export function jwtSubject(token: string | null | undefined): string | null {
  if (!token) return null;
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const json = JSON.parse(globalThis.atob(padded)) as { sub?: unknown };
    return typeof json.sub === "string" && json.sub ? json.sub : null;
  } catch {
    return null;
  }
}
