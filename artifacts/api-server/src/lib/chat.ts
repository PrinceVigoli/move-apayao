import { z } from "zod";
import { CHAT_OPEN } from "./trip-status";

/**
 * Part 26: driver–passenger trip chat. Pure rules only (no DB, no Redis), so
 * every decision here has a unit test. Storage and side effects live in
 * lib/chat-db.ts and lib/chat-realtime.ts; HTTP and SSE in routes/trip-chat.ts.
 *
 * Message bodies are personal data: nothing in the chat code logs them.
 */

export const CHAT_BODY_MAX_CHARS = 500;
/** A completed trip's chat stays open this long, for lost items. */
export const CHAT_AFTER_COMPLETION_MS = 30 * 60_000;
export const CHAT_RATE_PER_MINUTE = 20;
export const CHAT_RATE_WINDOW_MS = 60_000;
/**
 * Messages one sender may send on one trip (ruling on review m9: per sender,
 * not shared, so one side can't use up the other's allowance).
 */
export const CHAT_MAX_PER_SENDER_PER_TRIP = 300;
/** Photos one sender may send on one trip; they count toward the message limits too. */
export const CHAT_PHOTOS_PER_SENDER_PER_TRIP = 20;
/**
 * The body of a photo message. It is stored as an ordinary text, so an app
 * from before release 2 shows this line; a new app looks at `photo` first.
 */
export const CHAT_PHOTO_BODY = "Sent a photo. Update the app to see it.";
/** Redis presence key TTL; the stream refreshes it on every ping. */
export const CHAT_PRESENCE_TTL_S = 40;
export const CHAT_PING_INTERVAL_MS = 25_000;
/** At most one push per recipient per trip in this window. */
export const CHAT_PUSH_COALESCE_MS = 20_000;
/** Stream fallback when Redis is not configured. */
export const CHAT_DB_POLL_MS = 3_000;
export const CHAT_RETENTION_DAYS = 90;
export const CHAT_PUSH_PREVIEW_CHARS = 80;
export const CHAT_PAGE_DEFAULT = 50;
export const CHAT_PAGE_MAX = 100;

/** Apayao bounding box `120.70,17.50,121.80,18.70` (minLon, minLat, maxLon, maxLat). */
export const APAYAO_BBOX = { minLon: 120.7, minLat: 17.5, maxLon: 121.8, maxLat: 18.7 } as const;

export type ChatSenderRole = "passenger" | "driver";
export const CHAT_SENDER_ROLES = ["passenger", "driver"] as const;
export const CHAT_MESSAGE_KINDS = ["text", "quick_reply", "location", "deleted"] as const;
export type ChatMessageKind = (typeof CHAT_MESSAGE_KINDS)[number];

export const DRIVER_QUICK_REPLIES = {
  on_my_way: "I'm on my way",
  arrived: "I've arrived at the pickup",
  running_late: "Running about 5 minutes late",
  wait_at_road: "Please wait by the main road",
  cant_find_you: "I can't find you — where exactly are you?",
} as const;

export const PASSENGER_QUICK_REPLIES = {
  coming_out: "I'm coming out now",
  at_pickup: "I'm at the pickup point",
  wait_2_min: "Please wait 2 minutes",
  where_are_you: "Where are you?",
} as const;

/** The passenger's "Share location" button sends a `location` message, never a quick reply. */
export const SHARE_LOCATION_CODE = "share_location";

/** Every code a `quick_reply` row may hold (the DB check lists the same). */
export const QUICK_REPLY_CODES = [
  ...Object.keys(DRIVER_QUICK_REPLIES),
  ...Object.keys(PASSENGER_QUICK_REPLIES),
] as readonly string[];

/** The English text of a quick reply for this sender, or null when the code isn't theirs. */
export function quickReplyText(role: ChatSenderRole, code: string): string | null {
  const list: Record<string, string> = role === "driver" ? DRIVER_QUICK_REPLIES : PASSENGER_QUICK_REPLIES;
  return Object.hasOwn(list, code) ? list[code]! : null;
}

// --- Text normalization -------------------------------------------------------

// C0 and C1 controls except the newline (tab included).
const CONTROLS_EXCEPT_NEWLINE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g;
// Bidi embeddings, overrides and isolates: they let a message disguise what it says.
const BIDI_CONTROLS = /[‪-‮⁦-⁩]/g;
// Three or more newlines, possibly with blank-looking lines between them.
const NEWLINE_RUNS = /\n(?:[^\S\n]*\n){2,}/g;
// What a reader can't see: whitespace, format characters and default-ignorables.
const INVISIBLE = /[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

export type NormalizedText = { ok: true; text: string } | { ok: false; code: "EMPTY_MESSAGE" | "MESSAGE_TOO_LONG" };

/**
 * NFC, newline-normalized, control characters (except newline) and bidi
 * controls stripped, runs of more than 2 newlines collapsed to 2, trimmed.
 * Invisible-only text is rejected. Length is 1–500 characters counted in code
 * points, as Postgres `char_length` counts them. Phone numbers and links are
 * not filtered: the office can review chats.
 */
export function normalizeChatText(raw: string): NormalizedText {
  const text = raw
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(CONTROLS_EXCEPT_NEWLINE, "")
    .replace(BIDI_CONTROLS, "")
    .replace(NEWLINE_RUNS, "\n\n")
    .trim();
  if (text.replace(INVISIBLE, "") === "") return { ok: false, code: "EMPTY_MESSAGE" };
  if ([...text].length > CHAT_BODY_MAX_CHARS) return { ok: false, code: "MESSAGE_TOO_LONG" };
  return { ok: true, text };
}

export function insideApayao(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= APAYAO_BBOX.minLat &&
    lat <= APAYAO_BBOX.maxLat &&
    lon >= APAYAO_BBOX.minLon &&
    lon <= APAYAO_BBOX.maxLon
  );
}

// --- Send body ----------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SendChatMessageBody = z.object({
  clientMessageId: z.string().regex(UUID, "clientMessageId must be a UUID"),
  kind: z.enum(["text", "quick_reply", "location"]),
  // A generous pre-normalization cap; the real 500-character rule follows.
  body: z.string().max(8_000).nullish(),
  quickReplyCode: z.string().max(64).nullish(),
  lat: z.number().nullish(),
  lon: z.number().nullish(),
});

export type PreparedChatMessage = {
  clientMessageId: string;
  kind: "text" | "quick_reply" | "location";
  body: string | null;
  quickReplyCode: string | null;
  lat: number | null;
  lon: number | null;
};

export type PrepareResult =
  | { ok: true; message: PreparedChatMessage }
  | { ok: false; error: string; code: string };

/** Validates and normalizes a send request for the sender's role (400 on failure). */
export function prepareChatMessage(raw: unknown, role: ChatSenderRole): PrepareResult {
  const parsed = SendChatMessageBody.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Invalid message", code: "INVALID_MESSAGE" };
  const { clientMessageId, kind } = parsed.data;
  const base = { clientMessageId: clientMessageId.toLowerCase(), quickReplyCode: null, lat: null, lon: null };
  if (kind === "text") {
    const normalized = normalizeChatText(parsed.data.body ?? "");
    if (!normalized.ok) {
      return {
        ok: false,
        code: normalized.code,
        error:
          normalized.code === "EMPTY_MESSAGE"
            ? "Type a message first."
            : `Messages can be up to ${CHAT_BODY_MAX_CHARS} characters.`,
      };
    }
    return { ok: true, message: { ...base, kind, body: normalized.text } };
  }
  if (kind === "quick_reply") {
    const code = parsed.data.quickReplyCode ?? "";
    const text = quickReplyText(role, code);
    if (!text) return { ok: false, error: "Unknown quick reply", code: "INVALID_QUICK_REPLY" };
    // The body holds the text rendered at send time.
    return { ok: true, message: { ...base, kind, body: text, quickReplyCode: code } };
  }
  if (role !== "passenger") {
    return { ok: false, error: "Only the passenger can share a location", code: "LOCATION_NOT_ALLOWED" };
  }
  const { lat, lon } = parsed.data;
  if (lat == null || lon == null || !insideApayao(lat, lon)) {
    return { ok: false, error: "That location is outside Apayao", code: "LOCATION_OUT_OF_AREA" };
  }
  return { ok: true, message: { ...base, kind, body: null, lat, lon } };
}

// --- Send window --------------------------------------------------------------

export type ChatClosedReason = "not_started" | "cancelled" | "expired";
export type ChatWindow =
  | { open: true; closesAt: Date | null }
  | { open: false; reason: ChatClosedReason; closesAt: Date | null };

/**
 * Sending is allowed while accepted, arrived or in_progress, and for 30
 * minutes after completion. `now` must be server (DB) time (rule 9).
 */
export function chatWindow(trip: { status: string; completedAt: Date | null }, now: Date): ChatWindow {
  if ((CHAT_OPEN as readonly string[]).includes(trip.status)) return { open: true, closesAt: null };
  if (trip.status === "completed") {
    if (!trip.completedAt) return { open: false, reason: "expired", closesAt: null };
    const closesAt = new Date(trip.completedAt.getTime() + CHAT_AFTER_COMPLETION_MS);
    return now.getTime() < closesAt.getTime() ? { open: true, closesAt } : { open: false, reason: "expired", closesAt };
  }
  if (trip.status === "cancelled") return { open: false, reason: "cancelled", closesAt: null };
  return { open: false, reason: "not_started", closesAt: null };
}

// --- Who sees what ------------------------------------------------------------

/** Part 14 admin scope, defined once in lib/admin-scope.ts. */
import type { AdminScope } from "./admin-scope";
export type { AdminScope };

export type ChatViewer = { userId: string; role: string; adminScope: AdminScope | null };

export type ChatAccess =
  | { kind: "passenger" }
  | { kind: "driver" }
  /** Read-only, audited. */
  | { kind: "admin" }
  /** 403: not a participant (a driver rematched away included). */
  | { kind: "forbidden" }
  /** 404: a municipal admin outside their scope can't probe other towns. */
  | { kind: "not_found" };

/**
 * Participants are the passenger and the CURRENTLY assigned driver, read at
 * request time. An earlier driver loses access the moment the trip moves.
 */
export function chatAccess(
  trip: { passengerId: string; driverId: string | null; driverMunicipality?: string | null },
  viewer: ChatViewer,
): ChatAccess {
  if (viewer.userId === trip.passengerId) return { kind: "passenger" };
  if (trip.driverId != null && viewer.userId === trip.driverId) return { kind: "driver" };
  const scope = viewer.adminScope;
  if (scope?.kind === "province") return { kind: "admin" };
  if (scope?.kind === "municipality") {
    return trip.driverId != null && trip.driverMunicipality != null && trip.driverMunicipality === scope.municipality
      ? { kind: "admin" }
      : { kind: "not_found" };
  }
  return { kind: "forbidden" };
}

/** A driver sees only the messages of their own assignment (`driver_id`). */
export function messageVisibleTo(access: ChatAccess, messageDriverId: string, viewerId: string): boolean {
  if (access.kind === "driver") return messageDriverId === viewerId;
  return access.kind === "passenger" || access.kind === "admin";
}

// --- Rate limits --------------------------------------------------------------

export type RateDecision =
  | { ok: true }
  | { ok: false; code: "CHAT_RATE_LIMITED"; retryAfter: number }
  | { ok: false; code: "CHAT_TRIP_LIMIT"; retryAfter: null };

/**
 * 20 messages a minute per user per trip, and 300 per user per trip.
 * `recentSendTimes` are this sender's sends on this trip (DB time), any order;
 * `sentInTrip` is how many this sender has sent on this trip.
 * retryAfter is the whole seconds until enough of them leave the window.
 */
export function chatRateDecision(input: { recentSendTimes: Date[]; sentInTrip: number; now: Date }): RateDecision {
  if (input.sentInTrip >= CHAT_MAX_PER_SENDER_PER_TRIP) return { ok: false, code: "CHAT_TRIP_LIMIT", retryAfter: null };
  const nowMs = input.now.getTime();
  const inWindow = input.recentSendTimes
    .map((d) => d.getTime())
    .filter((t) => nowMs - t < CHAT_RATE_WINDOW_MS)
    .sort((a, b) => a - b);
  if (inWindow.length < CHAT_RATE_PER_MINUTE) return { ok: true };
  // The send whose expiry brings the count back under the limit.
  const freesAt = inWindow[inWindow.length - CHAT_RATE_PER_MINUTE]! + CHAT_RATE_WINDOW_MS;
  return { ok: false, code: "CHAT_RATE_LIMITED", retryAfter: Math.max(1, Math.ceil((freesAt - nowMs) / 1000)) };
}

// --- Push ---------------------------------------------------------------------

export type PushDecision = "push" | "skip_closed" | "skip_present";

/** Push only while the chat is open and the recipient has no live chat stream. */
export function pushDecision(input: { chatOpen: boolean; recipientPresent: boolean }): PushDecision {
  if (!input.chatOpen) return "skip_closed";
  if (input.recipientPresent) return "skip_present";
  return "push";
}

/** One push per recipient per trip every 20 s. */
export function coalesceAllows(lastPushAtMs: number | null, nowMs: number, windowMs = CHAT_PUSH_COALESCE_MS): boolean {
  return lastPushAtMs == null || nowMs - lastPushAtMs >= windowMs;
}

export function chatPushContent(
  senderRole: ChatSenderRole,
  message: { kind: string; body: string | null; photoWidth?: number | null },
): { title: string; body: string } {
  const title = senderRole === "driver" ? "New message from your driver" : "New message from your passenger";
  if (message.photoWidth != null) return { title, body: "Sent a photo" };
  if (message.kind === "location") return { title, body: "Shared a location" };
  const flat = (message.body ?? "").replace(/\s+/g, " ").trim();
  return { title, body: [...flat].slice(0, CHAT_PUSH_PREVIEW_CHARS).join("") };
}

// --- Fetch paging and read pointer ----------------------------------------------

/** A message id from a query or header: a non-negative safe integer, else null. */
export function parseMessageId(raw: unknown): number | null {
  if (typeof raw !== "string" || !/^\d{1,16}$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

export type ChatPage =
  | { ok: true; mode: "latest"; limit: number }
  | { ok: true; mode: "after" | "before"; cursor: number; limit: number }
  | { ok: false; error: string };

/** `?after=<id>` (ascending, newer), `?before=<id>` (paging back) or neither (the latest page). */
export function parseChatPage(query: Record<string, unknown>): ChatPage {
  let limit = CHAT_PAGE_DEFAULT;
  if (query.limit !== undefined) {
    const parsed = parseMessageId(query.limit);
    if (parsed === null || parsed < 1) return { ok: false, error: "Invalid limit" };
    limit = Math.min(parsed, CHAT_PAGE_MAX);
  }
  const hasAfter = query.after !== undefined;
  const hasBefore = query.before !== undefined;
  if (hasAfter && hasBefore) return { ok: false, error: "Use either after or before" };
  if (hasAfter) {
    const cursor = parseMessageId(query.after);
    if (cursor === null) return { ok: false, error: "Invalid after" };
    return { ok: true, mode: "after", cursor, limit };
  }
  if (hasBefore) {
    const cursor = parseMessageId(query.before);
    if (cursor === null || cursor < 1) return { ok: false, error: "Invalid before" };
    return { ok: true, mode: "before", cursor, limit };
  }
  return { ok: true, mode: "latest", limit };
}

/** An id past the newest message the reader can see is clamped to it; no messages, no pointer. */
export function clampReadPointer(requested: number, newestVisibleId: number | null): number | null {
  if (newestVisibleId == null) return null;
  return Math.min(requested, newestVisibleId);
}

// --- Stream cursor, replay and de-duplication ----------------------------------

/** Reconnects send Last-Event-ID (the SSE standard); it wins over `?after`. Neither: live only. */
export function resolveStreamCursor(lastEventId: unknown, after: unknown): number | null {
  return parseMessageId(lastEventId) ?? parseMessageId(after);
}

/** Every row past `lastSentId` exactly once, ascending by id. */
export function mergeChatBatch<T extends { id: number }>(
  lastSentId: number,
  ...batches: T[][]
): { toSend: T[]; lastSentId: number } {
  const byId = new Map<number, T>();
  for (const batch of batches) {
    for (const row of batch) if (row.id > lastSentId && !byId.has(row.id)) byId.set(row.id, row);
  }
  const toSend = [...byId.values()].sort((a, b) => a.id - b.id);
  return { toSend, lastSentId: toSend.length > 0 ? toSend[toSend.length - 1]!.id : lastSentId };
}

/**
 * Sends a trip's messages to one stream in id order, each once. A Redis
 * notification (or a poll tick) only calls `drain()`; the rows always come
 * from the DB past the last id sent. Sends on a trip are serialised by a
 * per-trip lock (lib/chat-db.ts), so ids commit in order and "everything past
 * the last id sent" never skips a message that commits later.
 *
 * Single-flight: a drain requested while one runs makes it loop once more,
 * so a notification that arrives during the replay is never lost.
 */
export function createChatDrainer<T extends { id: number }>(options: {
  cursor: number;
  pageSize: number;
  fetchAfter: (after: number, limit: number) => Promise<T[]>;
  send: (row: T) => void;
}): { drain: () => Promise<void>; lastSentId: () => number } {
  let last = options.cursor;
  let running: Promise<void> | null = null;
  let again = false;

  const loop = async () => {
    do {
      again = false;
      for (;;) {
        const rows = await options.fetchAfter(last, options.pageSize);
        const merged = mergeChatBatch(last, rows);
        for (const row of merged.toSend) options.send(row);
        last = merged.lastSentId;
        if (rows.length < options.pageSize) break;
      }
    } while (again);
  };

  return {
    drain: () => {
      if (running) {
        again = true;
        return running;
      }
      running = loop().finally(() => {
        running = null;
      });
      return running;
    },
    lastSentId: () => last,
  };
}
