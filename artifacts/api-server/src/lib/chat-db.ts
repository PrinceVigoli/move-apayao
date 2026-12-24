import { and, asc, desc, eq, gt, inArray, isNotNull, lt, sql, type SQL } from "drizzle-orm";
import {
  auditLogsTable,
  db,
  incidentReportsTable,
  sweeperRunsTable,
  tripChatReadsTable,
  tripMessagePhotosTable,
  tripMessagesTable,
  tripsTable,
  type IncidentReport,
  type TripMessage,
} from "@workspace/db";
import { scopeFor } from "./admin-scope";
import {
  CHAT_PHOTOS_PER_SENDER_PER_TRIP,
  CHAT_RATE_PER_MINUTE,
  CHAT_RATE_WINDOW_MS,
  CHAT_RETENTION_DAYS,
  chatAccess,
  chatPushContent,
  chatRateDecision,
  chatWindow,
  clampReadPointer,
  prepareChatMessage,
  pushDecision,
  type AdminScope,
  type ChatAccess,
  type ChatClosedReason,
  type ChatPage,
  type ChatSenderRole,
  type ChatWindow,
  type PreparedChatMessage,
} from "./chat";
import { claimChatPushSlot, isChatPresent, publishChatEvent } from "./chat-realtime";
import type { Transaction } from "./driver-lock";
import { insertIncidentReport, notifyStaffOfIncident } from "./incidents";
import { logger } from "./logger";
import { isUniqueViolation } from "./pg-errors";
import { sendPushToUser } from "./push";
import { runExclusive } from "./sweeper-lock";
import { TERMINAL } from "./trip-status";

/**
 * Part 26 storage: send, fetch, read cursor, report, admin transcript,
 * retention. Rules come from lib/chat.ts; this file applies them inside
 * transactions. Never log message bodies.
 */

type Executor = typeof db | Transaction;
export type ChatUser = { id: string; role: string };
export type ChatError = {
  kind: "error";
  status: number;
  body: { error: string; code?: string; reason?: ChatClosedReason; retryAfter?: number | null };
};

/**
 * Advisory-lock namespace for per-trip chat sends (ASCII "CHAT"). Two-key
 * form, apart from the per-driver (single-key) and sweeper ("MOVE") locks.
 */
export const CHAT_LOCK_NAMESPACE = 0x43484154;

/**
 * The chat-reading admin scope of a user, from lib/admin-scope.ts `scopeFor`.
 * Part 14 grants a municipal admin view (drivers), approve and reports only,
 * not trip chats, so a municipality scope stays fail-closed here (null): a
 * municipal admin is an ordinary non-participant. Province scope only.
 * (GET /admin/trips/:id/chat is also requireRole("admin"), which refuses it.)
 */
export function chatAdminScope(user: ChatUser): AdminScope | null {
  const scope = scopeFor(user);
  return scope?.kind === "province" ? scope : null;
}

export const chatError = (status: number, error: string, extra: Omit<ChatError["body"], "error"> = {}): ChatError => ({
  kind: "error",
  status,
  body: { error, ...extra },
});

const NOT_FOUND = chatError(404, "Trip not found");
const FORBIDDEN = chatError(403, "Only the passenger and the assigned driver can use this chat", { code: "CHAT_FORBIDDEN" });

/** Maps a non-participant access to its error. Admins are read-only through the admin transcript. */
export function participantError(access: ChatAccess): ChatError | null {
  if (access.kind === "passenger" || access.kind === "driver") return null;
  if (access.kind === "not_found") return NOT_FOUND;
  if (access.kind === "admin") {
    return chatError(403, "Admins read trip chats read-only from the trip's Chat tab", { code: "CHAT_READ_ONLY" });
  }
  return FORBIDDEN;
}

type ChatTrip = {
  id: number;
  passengerId: string;
  driverId: string | null;
  status: string;
  completedAt: Date | null;
  pickupLat: number;
  pickupLon: number;
};

const chatTripColumns = {
  id: tripsTable.id,
  passengerId: tripsTable.passengerId,
  driverId: tripsTable.driverId,
  status: tripsTable.status,
  completedAt: tripsTable.completedAt,
  pickupLat: tripsTable.pickupLat,
  pickupLon: tripsTable.pickupLon,
};

/** The trip (optionally locked FOR SHARE) and the DB clock (rule 9). */
export async function loadChatTrip(
  executor: Executor,
  tripId: number,
  lock: "share" | null = null,
): Promise<{ trip: ChatTrip; now: Date } | null> {
  const query = executor.select(chatTripColumns).from(tripsTable).where(eq(tripsTable.id, tripId));
  const [trip] = lock ? await query.for("share") : await query;
  if (!trip) return null;
  const clock = await executor.execute<{ now: Date | string }>(sql`select now() as now`);
  return { trip, now: new Date(clock.rows[0]!.now) };
}

export function accessFor(trip: ChatTrip, user: ChatUser): ChatAccess {
  return chatAccess(trip, { userId: user.id, role: user.role, adminScope: chatAdminScope(user) });
}

/** The messages a participant may see: a driver only their own assignment's. */
export function visibleTo(tripId: number, access: ChatAccess, userId: string): SQL {
  const ofTrip = eq(tripMessagesTable.tripId, tripId);
  return access.kind === "driver" ? and(ofTrip, eq(tripMessagesTable.driverId, userId))! : ofTrip;
}

export type ChatMessageView = {
  id: number;
  tripId: number;
  driverId: string;
  senderRole: ChatSenderRole;
  mine: boolean;
  kind: TripMessage["kind"];
  body: string | null;
  quickReplyCode: string | null;
  lat: number | null;
  lon: number | null;
  /** Set for a photo message; the bytes have their own endpoint (lib/chat-photo-db.ts). */
  photo: { width: number; height: number } | null;
  clientMessageId: string | null;
  createdAt: string;
};

/** A message as one viewer sees it. The other side's clientMessageId is not theirs to know. */
export function toChatMessageView(row: TripMessage, viewerId: string, opts: { staff?: boolean } = {}): ChatMessageView {
  const mine = row.senderId != null && row.senderId === viewerId;
  // A deleted account's message kept as incident evidence (erase pending):
  // participants see it as deleted already; only staff see the content.
  const hidden = row.erasePendingAt != null && !opts.staff;
  // A server from before release 2 blanks a message without clearing its photo size.
  const hasPhoto = !hidden && row.kind !== "deleted" && row.photoWidth != null && row.photoHeight != null;
  return {
    id: row.id,
    tripId: row.tripId,
    driverId: row.driverId,
    senderRole: row.senderRole as ChatSenderRole,
    mine,
    kind: hidden ? "deleted" : row.kind,
    body: hidden ? null : row.body,
    quickReplyCode: hidden ? null : row.quickReplyCode,
    lat: hidden ? null : row.lat,
    lon: hidden ? null : row.lon,
    photo: hasPhoto ? { width: row.photoWidth!, height: row.photoHeight! } : null,
    clientMessageId: mine ? row.clientMessageId : null,
    createdAt: row.createdAt.toISOString(),
  };
}

function windowFields(window: ChatWindow) {
  return {
    chatOpen: window.open,
    closesAt: window.closesAt?.toISOString() ?? null,
    closedReason: window.open ? null : window.reason,
  };
}

// --- Send ---------------------------------------------------------------------

export type SendChatResult =
  | {
      kind: "created";
      message: TripMessage;
      senderRole: ChatSenderRole;
      recipientId: string | null;
      /** Post-commit side effects (rule 22): publish and push. Never throws. */
      after: () => Promise<void>;
    }
  | { kind: "replay"; message: TripMessage }
  | ChatError;

/** The caller's side of the chat, or why they may not send in it. */
export async function chatSenderRole(tripId: number, user: ChatUser): Promise<{ kind: "ok"; role: ChatSenderRole } | ChatError> {
  const loaded = await loadChatTrip(db, tripId);
  if (!loaded) return NOT_FOUND;
  const access = accessFor(loaded.trip, user);
  return participantError(access) ?? { kind: "ok", role: access.kind as ChatSenderRole };
}

/** Sends one text, quick reply or location. */
export async function sendChatMessage(tripId: number, user: ChatUser, rawBody: unknown): Promise<SendChatResult> {
  // Validate against the caller's role (quick-reply codes differ) before any
  // lock is taken; the transaction re-checks the participant.
  const sender = await chatSenderRole(tripId, user);
  if (sender.kind === "error") return sender;
  const checked = prepareChatMessage(rawBody, sender.role);
  if (!checked.ok) return chatError(400, checked.error, { code: checked.code });
  return storeChatMessage(tripId, user, sender.role, checked.message);
}

/**
 * Stores one message, and its cleaned photo when it has one. In one
 * transaction (rules 1 and 2):
 * 0. the sender's users row FOR SHARE, first (review m1). The insert's
 *    deleted-account guard takes that lock anyway; taking it before the
 *    trip lock gives the same users → trips order as account deletion
 *    (users FOR UPDATE, then its trips update), so the two can't deadlock.
 *    A send waiting behind a deletion then gets the guard's 403;
 * 1. a per-trip advisory lock serialises sends on the trip, so ids commit in
 *    ascending order (gap-free streams) and the rate counts are exact;
 * 2. `SELECT … FOR SHARE` on the trip, so a cancel, completion or rematch
 *    can't commit between the checks below and this insert;
 * 3. the participant check against the driver assigned right now;
 * 4. an idempotent replay of the same clientMessageId (200, even once closed);
 * 5. the send window (409 CHAT_CLOSED), the photo limit and the rate limits
 *    (429; all per sender per trip);
 * 6. the insert, stamped with the current driver, then the photo.
 */
export async function storeChatMessage(
  tripId: number,
  user: ChatUser,
  /** The role the message was prepared for. */
  expectedRole: ChatSenderRole,
  prepared: PreparedChatMessage,
  photo: { bytes: Buffer; width: number; height: number } | null = null,
): Promise<SendChatResult> {
  const outcome = await db.transaction(async (trx) => {
    await trx.execute(sql`select 1 from users where id = ${user.id} for share`);
    await trx.execute(sql`select pg_advisory_xact_lock(${CHAT_LOCK_NAMESPACE}::int4, ${tripId}::int4)`);
    const loaded = await loadChatTrip(trx, tripId, "share");
    if (!loaded) return NOT_FOUND;
    const { trip, now } = loaded;
    const access = accessFor(trip, user);
    const refused = participantError(access);
    if (refused) return refused;
    const senderRole = access.kind as ChatSenderRole;
    if (senderRole !== expectedRole) return FORBIDDEN;

    const [existing] = await trx
      .select()
      .from(tripMessagesTable)
      .where(
        and(
          eq(tripMessagesTable.tripId, tripId),
          eq(tripMessagesTable.senderId, user.id),
          eq(tripMessagesTable.clientMessageId, prepared.clientMessageId),
        ),
      );
    if (existing) return { kind: "replay" as const, message: existing };

    const window = chatWindow(trip, now);
    if (!window.open) {
      return chatError(409, "This chat is closed", { code: "CHAT_CLOSED", reason: window.reason });
    }

    const [{ total, photos }] = (await trx
      .select({ total: sql<number>`count(*)::int`, photos: sql<number>`count(${tripMessagesTable.photoWidth})::int` })
      .from(tripMessagesTable)
      .where(and(eq(tripMessagesTable.tripId, tripId), eq(tripMessagesTable.senderId, user.id)))) as [
      { total: number; photos: number },
    ];
    if (photo && Number(photos) >= CHAT_PHOTOS_PER_SENDER_PER_TRIP) {
      return chatError(429, "You have sent the most photos for this trip.", { code: "CHAT_PHOTO_LIMIT" });
    }
    const recent = await trx
      .select({ createdAt: tripMessagesTable.createdAt })
      .from(tripMessagesTable)
      .where(
        and(
          eq(tripMessagesTable.tripId, tripId),
          eq(tripMessagesTable.senderId, user.id),
          gt(tripMessagesTable.createdAt, new Date(now.getTime() - CHAT_RATE_WINDOW_MS)),
        ),
      )
      .orderBy(desc(tripMessagesTable.createdAt))
      .limit(CHAT_RATE_PER_MINUTE * 2);
    const rate = chatRateDecision({ recentSendTimes: recent.map((r) => r.createdAt), sentInTrip: Number(total), now });
    if (!rate.ok) {
      return chatError(
        429,
        rate.code === "CHAT_TRIP_LIMIT"
          ? "This trip's chat has reached its message limit"
          : "You're sending messages too fast. Wait a moment.",
        { code: rate.code, retryAfter: rate.retryAfter },
      );
    }

    const [created] = await trx
      .insert(tripMessagesTable)
      .values({
        tripId,
        driverId: trip.driverId!,
        senderId: user.id,
        senderRole,
        kind: prepared.kind,
        body: prepared.body,
        quickReplyCode: prepared.quickReplyCode,
        lat: prepared.lat,
        lon: prepared.lon,
        photoWidth: photo?.width ?? null,
        photoHeight: photo?.height ?? null,
        clientMessageId: prepared.clientMessageId,
      })
      .returning();
    if (photo) {
      await trx
        .insert(tripMessagePhotosTable)
        .values({ messageId: created!.id, mimeType: "image/jpeg", bytes: photo.bytes });
    }
    const recipientId = senderRole === "passenger" ? trip.driverId : trip.passengerId;
    return { kind: "created" as const, message: created!, senderRole, recipientId, chatOpen: window.open };
  });

  if (outcome.kind !== "created") return outcome;
  const { message, senderRole, recipientId, chatOpen } = outcome;
  return {
    kind: "created",
    message,
    senderRole,
    recipientId,
    after: () => afterChatMessageSent(message, senderRole, recipientId, chatOpen),
  };
}

/** Publish, then push the recipient unless they are watching the chat or were pushed in the last 20 s. */
async function afterChatMessageSent(
  message: TripMessage,
  senderRole: ChatSenderRole,
  recipientId: string | null,
  chatOpen: boolean,
): Promise<void> {
  try {
    await publishChatEvent(message.tripId, { type: "message", id: message.id, driverId: message.driverId });
    if (!recipientId) return;
    const present = await isChatPresent(message.tripId, recipientId);
    if (pushDecision({ chatOpen, recipientPresent: present }) !== "push") return;
    // The trip may have been cancelled (or its window run out) since the
    // send committed: no push once the chat is closed (review m5).
    const latest = await loadChatTrip(db, message.tripId);
    if (!latest || !chatWindow(latest.trip, latest.now).open) return;
    if (!(await claimChatPushSlot(message.tripId, recipientId))) return;
    const content = chatPushContent(senderRole, message);
    await sendPushToUser(recipientId, {
      ...content,
      channelId: "rides",
      data: { type: "trip_chat", tripId: message.tripId, messageId: message.id },
    });
  } catch (error) {
    logger.warn({ err: error, tripId: message.tripId, messageId: message.id }, "Chat post-send effects failed");
  }
}

// --- Fetch --------------------------------------------------------------------

export type ChatFetchResult =
  | {
      kind: "ok";
      messages: ChatMessageView[];
      myLastReadId: number;
      otherLastReadId: number;
      chatOpen: boolean;
      closesAt: string | null;
      closedReason: ChatClosedReason | null;
      /** This server takes chat photos; an app that does not see it shows no photo button. */
      photosAllowed: true;
    }
  | ChatError;

async function readPointer(executor: Executor, tripId: number, userId: string | null): Promise<number> {
  if (!userId) return 0;
  const [row] = await executor
    .select({ id: tripChatReadsTable.lastReadMessageId })
    .from(tripChatReadsTable)
    .where(and(eq(tripChatReadsTable.tripId, tripId), eq(tripChatReadsTable.userId, userId)));
  return row?.id ?? 0;
}

/** The other participant: the passenger for a driver, the current driver for the passenger. */
function otherParticipant(trip: ChatTrip, access: ChatAccess): string | null {
  return access.kind === "driver" ? trip.passengerId : trip.driverId;
}

export async function fetchChatMessages(
  tripId: number,
  user: ChatUser,
  page: Extract<ChatPage, { ok: true }>,
): Promise<ChatFetchResult> {
  const loaded = await loadChatTrip(db, tripId);
  if (!loaded) return NOT_FOUND;
  const { trip, now } = loaded;
  const access = accessFor(trip, user);
  const refused = participantError(access);
  if (refused) return refused;

  const where = visibleTo(tripId, access, user.id);
  let rows: TripMessage[];
  if (page.mode === "after") {
    rows = await db
      .select()
      .from(tripMessagesTable)
      .where(and(where, gt(tripMessagesTable.id, page.cursor)))
      .orderBy(asc(tripMessagesTable.id))
      .limit(page.limit);
  } else {
    rows = (
      await db
        .select()
        .from(tripMessagesTable)
        .where(page.mode === "before" ? and(where, lt(tripMessagesTable.id, page.cursor)) : where)
        .orderBy(desc(tripMessagesTable.id))
        .limit(page.limit)
    ).reverse();
  }

  const [myLastReadId, otherLastReadId] = await Promise.all([
    readPointer(db, tripId, user.id),
    readPointer(db, tripId, otherParticipant(trip, access)),
  ]);
  return {
    kind: "ok",
    messages: rows.map((row) => toChatMessageView(row, user.id)),
    myLastReadId,
    otherLastReadId,
    ...windowFields(chatWindow(trip, now)),
    photosAllowed: true,
  };
}

/** Stream replay page: visible messages past `after`, ascending. */
export async function fetchVisibleAfter(
  tripId: number,
  access: ChatAccess,
  userId: string,
  after: number,
  limit: number,
): Promise<TripMessage[]> {
  return db
    .select()
    .from(tripMessagesTable)
    .where(and(visibleTo(tripId, access, userId), gt(tripMessagesTable.id, after)))
    .orderBy(asc(tripMessagesTable.id))
    .limit(limit);
}

export async function newestVisibleId(executor: Executor, tripId: number, access: ChatAccess, userId: string): Promise<number | null> {
  const [row] = await executor
    .select({ id: sql<number | null>`max(${tripMessagesTable.id})::bigint` })
    .from(tripMessagesTable)
    .where(visibleTo(tripId, access, userId));
  return row?.id == null ? null : Number(row.id);
}

export async function otherReadPointer(trip: ChatTrip, access: ChatAccess): Promise<number> {
  return readPointer(db, trip.id, otherParticipant(trip, access));
}

// --- Read cursor --------------------------------------------------------------

export type MarkReadResult = { kind: "ok"; lastReadId: number } | ChatError;

/**
 * Moves the caller's read cursor forward, never back: `GREATEST(existing, new)`,
 * with the id clamped to the newest message the caller can see. A read is
 * allowed after the chat closed. Publishes `read` only when it advanced.
 */
export async function markChatRead(tripId: number, user: ChatUser, requested: number): Promise<MarkReadResult> {
  const loaded = await loadChatTrip(db, tripId);
  if (!loaded) return NOT_FOUND;
  const access = accessFor(loaded.trip, user);
  const refused = participantError(access);
  if (refused) return refused;

  const target = clampReadPointer(requested, await newestVisibleId(db, tripId, access, user.id));
  if (target == null) return { kind: "ok", lastReadId: await readPointer(db, tripId, user.id) };

  const [advanced] = await db
    .insert(tripChatReadsTable)
    .values({ tripId, userId: user.id, lastReadMessageId: target })
    .onConflictDoUpdate({
      target: [tripChatReadsTable.tripId, tripChatReadsTable.userId],
      set: {
        lastReadMessageId: sql`greatest(${tripChatReadsTable.lastReadMessageId}, excluded.last_read_message_id)`,
        updatedAt: sql`now()`,
      },
      setWhere: sql`${tripChatReadsTable.lastReadMessageId} < excluded.last_read_message_id`,
    })
    .returning({ lastReadId: tripChatReadsTable.lastReadMessageId });
  if (!advanced) return { kind: "ok", lastReadId: await readPointer(db, tripId, user.id) };
  await publishChatEvent(tripId, { type: "read", userId: user.id, lastReadId: advanced.lastReadId });
  return { kind: "ok", lastReadId: advanced.lastReadId };
}

// --- Report -------------------------------------------------------------------

export type ReportChatResult = { kind: "created" | "replay"; report: IncidentReport } | ChatError;

const CHAT_REPORT_TYPE = "chat_report";
const CHAT_REPORT_SEVERITY = "medium";

async function existingReport(reporterId: string, messageId: number): Promise<IncidentReport | undefined> {
  const [report] = await db
    .select()
    .from(incidentReportsTable)
    .where(and(eq(incidentReportsTable.reporterId, reporterId), eq(incidentReportsTable.tripMessageId, messageId)));
  return report;
}

/**
 * "Report message" on a received message: one `chat_report` incident (severity
 * medium) per reporter per message, linked to the trip and the message. While
 * it is open the retention sweeper keeps the trip's chat. The incident holds
 * no copy of the text; the message itself is the evidence.
 */
export async function reportChatMessage(tripId: number, messageId: number, user: ChatUser): Promise<ReportChatResult> {
  const loaded = await loadChatTrip(db, tripId);
  if (!loaded) return NOT_FOUND;
  const { trip } = loaded;
  const access = accessFor(trip, user);
  const refused = participantError(access);
  if (refused) return refused;

  const [message] = await db
    .select()
    .from(tripMessagesTable)
    .where(and(visibleTo(tripId, access, user.id), eq(tripMessagesTable.id, messageId)));
  if (!message) return chatError(404, "Message not found");
  if (message.senderRole === access.kind) {
    return chatError(409, "You can only report a message you received", { code: "CHAT_REPORT_OWN_MESSAGE" });
  }

  const prior = await existingReport(user.id, messageId);
  if (prior) return { kind: "replay", report: prior };

  let report: IncidentReport;
  try {
    report = await db.transaction((trx) =>
      insertIncidentReport(trx, {
        reporterId: user.id,
        tripId,
        tripMessageId: messageId,
        type: CHAT_REPORT_TYPE,
        severity: CHAT_REPORT_SEVERITY,
        lat: message.lat ?? trip.pickupLat,
        lon: message.lon ?? trip.pickupLon,
        description: `Chat message #${messageId} reported by the ${access.kind}. See the trip's chat.`,
      }),
    );
  } catch (error) {
    // A concurrent retry of the same report won the unique index.
    if (isUniqueViolation(error)) {
      const winner = await existingReport(user.id, messageId);
      if (winner) return { kind: "replay", report: winner };
    }
    // The message was swept (retention) between the read and the insert.
    if ((error as { code?: string; cause?: { code?: string } })?.code === "23503" ||
        (error as { cause?: { code?: string } })?.cause?.code === "23503") {
      return chatError(404, "Message not found");
    }
    throw error;
  }
  await notifyStaffOfIncident(report);
  return { kind: "created", report };
}

// --- Admin transcript ----------------------------------------------------------

export type AdminTranscriptResult =
  | {
      kind: "ok";
      transcript: {
        tripId: number;
        passengerId: string;
        driverId: string | null;
        status: string;
        messages: Array<
          Omit<ChatMessageView, "mine" | "clientMessageId"> & {
            senderId: string | null;
            reportIncidentIds: number[];
            erasePending: boolean;
          }
        >;
        reads: Array<{ userId: string; lastReadId: number }>;
      };
    }
  | ChatError;

/** The cap of a trip's transcript (300 sends per sender per trip, so this is the whole chat). */
const TRANSCRIPT_MAX = 1_000;

/**
 * Read-only admin view (dashboard Chat tab). The scope check runs inside the
 * transaction that locks the trip (rule 21), and the `trip_chat.viewed` audit
 * row commits with the read: it records that a view happened, not the content.
 * A photo shows only as its size here; opening one is audited on its own.
 */
export async function adminChatTranscript(tripId: number, admin: ChatUser): Promise<AdminTranscriptResult> {
  return db.transaction(async (trx) => {
    const [trip] = await trx
      .select({ ...chatTripColumns })
      .from(tripsTable)
      .where(eq(tripsTable.id, tripId))
      .for("share");
    if (!trip) return NOT_FOUND;
    const access = accessFor(trip, admin);
    if (access.kind === "not_found") return NOT_FOUND;
    if (access.kind !== "admin") return chatError(403, "Forbidden");

    await trx.insert(auditLogsTable).values({
      actorUserId: admin.id,
      action: "trip_chat.viewed",
      metadata: { tripId },
    });

    const rows = await trx
      .select()
      .from(tripMessagesTable)
      .where(eq(tripMessagesTable.tripId, tripId))
      .orderBy(asc(tripMessagesTable.id))
      .limit(TRANSCRIPT_MAX);
    const reports = rows.length
      ? await trx
          .select({ id: incidentReportsTable.id, messageId: incidentReportsTable.tripMessageId })
          .from(incidentReportsTable)
          .where(
            and(
              isNotNull(incidentReportsTable.tripMessageId),
              inArray(
                incidentReportsTable.tripMessageId,
                rows.map((r) => r.id),
              ),
            ),
          )
          .orderBy(asc(incidentReportsTable.id))
      : [];
    const reads = await trx
      .select({ userId: tripChatReadsTable.userId, lastReadId: tripChatReadsTable.lastReadMessageId })
      .from(tripChatReadsTable)
      .where(eq(tripChatReadsTable.tripId, tripId));

    return {
      kind: "ok" as const,
      transcript: {
        tripId,
        passengerId: trip.passengerId,
        driverId: trip.driverId,
        status: trip.status,
        messages: rows.map((row) => {
          const { mine: _mine, clientMessageId: _cid, ...view } = toChatMessageView(row, admin.id, { staff: true });
          return {
            ...view,
            senderId: row.senderId,
            reportIncidentIds: reports.filter((r) => r.messageId === row.id).map((r) => r.id),
            erasePending: row.erasePendingAt != null,
          };
        }),
        reads,
      },
    };
  });
}

// --- Account deletion (C17) and incident evidence (review m12) ---------------

/** A trip has an open incident: any incident_reports row on it not yet resolved. */
const openIncidentOn = (tripColumn: SQL) =>
  sql`exists (select 1 from incident_reports i where i.trip_id = ${tripColumn} and i.status <> 'resolved')`;

/**
 * Erases a deleted account's chat, inside the account-deletion transaction.
 * Messages on trips with no open incident are blanked now (`kind='deleted'`,
 * content and sender gone). Messages on a trip with an open incident are kept
 * as evidence and marked `erase_pending_at`: participants see them as deleted
 * at once, staff still see them, and they are blanked when the trip's last
 * open incident is resolved (`blankPendingChatMessages` from the incident
 * route) or by the daily retention run, whichever comes first.
 * A photo goes with the content of its message, in the same statement.
 * The user's read cursors go either way.
 *
 * No incident row is locked here (that would invert the incident route's
 * incident → users order). If a resolve commits while this runs, the rows can
 * stay marked with no open incident; the daily run blanks them.
 */
export async function eraseAccountChat(tx: Transaction, userId: string): Promise<void> {
  // ONE statement (review round 2): the open-incident check is evaluated once
  // per trip in a single snapshot, and each row is either blanked or marked.
  // Two statements under READ COMMITTED could let a resolve commit between
  // them and leave a row neither blanked nor marked.
  await tx.execute(sql`
    with erased as (
    update trip_messages m
       set kind = case when x.open then m.kind else 'deleted' end,
           body = case when x.open then m.body end,
           quick_reply_code = case when x.open then m.quick_reply_code end,
           lat = case when x.open then m.lat end,
           lon = case when x.open then m.lon end,
           photo_width = case when x.open then m.photo_width end,
           photo_height = case when x.open then m.photo_height end,
           sender_id = case when x.open then m.sender_id end,
           erase_pending_at = case when x.open then coalesce(m.erase_pending_at, now()) end
      from (
        select d.trip_id, ${openIncidentOn(sql`d.trip_id`)} as open
          from (select distinct trip_id from trip_messages where sender_id = ${userId}) d
      ) x
     where m.trip_id = x.trip_id and m.sender_id = ${userId}
     returning m.id, m.kind
    )
    delete from trip_message_photos p using erased e where p.message_id = e.id and e.kind = 'deleted'`);
  await tx.execute(sql`delete from trip_chat_reads where user_id = ${userId}`);
}

/**
 * Blanks erase-pending messages (and deletes their photos) whose trip has no open incident left. Pass a
 * trip id (an incident on it was just resolved) or nothing (daily catch-up).
 * Returns how many were blanked.
 */
export async function blankPendingChatMessages(executor: Executor, tripId?: number | null): Promise<number> {
  const result = await executor.execute<{ id: number }>(sql`
    with blanked as (
    update trip_messages m
       set kind = 'deleted', body = null, quick_reply_code = null, lat = null, lon = null,
           sender_id = null, photo_width = null, photo_height = null, erase_pending_at = null
     where m.erase_pending_at is not null
       ${tripId != null ? sql`and m.trip_id = ${tripId}` : sql``}
       and not ${openIncidentOn(sql`m.trip_id`)}
     returning m.id
    ),
    photos as (
      delete from trip_message_photos where message_id in (select id from blanked)
    )
    select id from blanked`);
  return result.rows.length;
}

/**
 * Deletes any photo left behind a blanked message. This server never leaves
 * one, but a server from before release 2 (a rollback, or a deploy where both
 * run) blanks a message without knowing about photos. Returns how many.
 */
export async function deletePhotosOfDeletedMessages(): Promise<number> {
  const result = await db.execute<{ id: number }>(sql`
    with gone as (
      delete from trip_message_photos p using trip_messages m
       where m.id = p.message_id and m.kind = 'deleted'
      returning p.message_id as id
    ),
    cleared as (
      update trip_messages set photo_width = null, photo_height = null where id in (select id from gone)
    )
    select id from gone`);
  return result.rows.length;
}

// --- Retention ----------------------------------------------------------------

const RETENTION_BATCH = 500;

/**
 * Deletes trip_messages (their photos go with them) and trip_chat_reads of trips that ended more than 90
 * days ago, in batches. A trip with an open incident (any type: chat_report,
 * safety report, SOS) keeps its chat until the incident is resolved. Uses DB
 * time only (rule 8) and is idempotent.
 */
export async function purgeExpiredTripChats(): Promise<{ trips: number; messages: number; reads: number }> {
  const totals = { trips: 0, messages: 0, reads: 0 };
  const terminal = sql.join(
    TERMINAL.map((status) => sql`${status}`),
    sql`, `,
  );
  const cutoff = sql`now() - make_interval(days => ${CHAT_RETENTION_DAYS})`;
  for (;;) {
    const result = await db.execute<{ trips: number; messages: number; reads: number }>(sql`
      with doomed as materialized (
        select t.id
        from trips t
        -- Start from trips that have a chat (bounded by retention itself),
        -- then key on when the trip ended, not on message age.
        where t.id in (select distinct m.trip_id from trip_messages m)
          and t.status in (${terminal})
          and coalesce(t.completed_at, t.cancelled_at, t.created_at) < ${cutoff}
          and not exists (
            select 1 from incident_reports i where i.trip_id = t.id and i.status <> 'resolved'
          )
        limit ${RETENTION_BATCH}
      ),
      deleted_reads as (
        delete from trip_chat_reads where trip_id in (select id from doomed) returning 1
      ),
      deleted_messages as (
        delete from trip_messages where trip_id in (select id from doomed) returning 1
      )
      select (select count(*) from doomed)::int as trips,
             (select count(*) from deleted_messages)::int as messages,
             (select count(*) from deleted_reads)::int as reads`);
    const row = result.rows[0]!;
    totals.trips += Number(row.trips);
    totals.messages += Number(row.messages);
    totals.reads += Number(row.reads);
    if (Number(row.trips) < RETENTION_BATCH) return totals;
  }
}

const RETENTION_JOB = "trip-chat-retention";

/**
 * The daily retention pass. Every instance's hourly timer calls it; the
 * advisory lock lets one run at a time, and the `sweeper_runs` row (Manila
 * date, DB time) makes it do the work once per day.
 */
export async function runChatRetention(): Promise<{
  trips: number;
  messages: number;
  reads: number;
  blanked: number;
  photos: number;
} | null> {
  const outcome = await runExclusive(RETENTION_JOB, async () => {
    const clock = await db.execute<{ today: string }>(
      sql`select to_char((now() at time zone 'Asia/Manila')::date, 'YYYY-MM-DD') as today`,
    );
    const today = clock.rows[0]!.today;
    const [last] = await db.select().from(sweeperRunsTable).where(eq(sweeperRunsTable.name, RETENTION_JOB));
    if (last && last.lastRunOn >= today) return null;
    // Deleted accounts' evidence whose incidents have all closed (m12).
    const blanked = await blankPendingChatMessages(db);
    const photos = await deletePhotosOfDeletedMessages();
    const totals = { ...(await purgeExpiredTripChats()), blanked, photos };
    await db
      .insert(sweeperRunsTable)
      .values({ name: RETENTION_JOB, lastRunOn: today })
      .onConflictDoUpdate({
        target: sweeperRunsTable.name,
        set: { lastRunOn: today, lastRunAt: sql`now()` },
      });
    return totals;
  });
  return outcome.ran ? outcome.value : null;
}

export function startChatRetentionSweeper(): void {
  const run = () =>
    runChatRetention()
      .then((totals) => {
        if (totals && (totals.trips > 0 || totals.blanked > 0 || totals.photos > 0)) logger.info(totals, "Trip chat retention removed expired chats");
      })
      .catch((error) => logger.error({ err: error }, "Trip chat retention failed"));
  void run();
  const timer = setInterval(run, 60 * 60 * 1000);
  timer.unref();
}
