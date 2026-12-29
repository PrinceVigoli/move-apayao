import { randomUUID } from "node:crypto";
import express, { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, usersTable } from "@workspace/db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { parseIdParam } from "../lib/http";
import { logger } from "../lib/logger";
import { chatPhotoLimiter } from "../lib/rate-limit";
import { openSubscriber } from "../lib/redis";
import { signChatTicket, verifyChatTicket } from "../lib/tokens";
import {
  CHAT_DB_POLL_MS,
  CHAT_PING_INTERVAL_MS,
  chatWindow,
  createChatDrainer,
  parseChatPage,
  parseMessageId,
  resolveStreamCursor,
  type ChatAccess,
} from "../lib/chat";
import {
  accessFor,
  adminChatTranscript,
  chatSenderRole,
  fetchChatMessages,
  fetchVisibleAfter,
  loadChatTrip,
  markChatRead,
  newestVisibleId,
  otherReadPointer,
  reportChatMessage,
  sendChatMessage,
  toChatMessageView,
  type ChatError,
  type SendChatResult,
} from "../lib/chat-db";
import {
  adminChatPhoto,
  chatPhotoFor,
  PHOTO_INVALID,
  PHOTO_TOO_LARGE,
  PHOTO_TYPE_UNSUPPORTED,
  sendChatPhoto,
} from "../lib/chat-photo-db";
import {
  chatChannel,
  clearChatPresence,
  markChatPresent,
  parseChatChannelEvent,
  tripUpdatesChannel,
} from "../lib/chat-realtime";

/**
 * Part 26: driver–passenger trip chat (trike trips; e-jeep reservations have
 * none). Participants are the passenger and the currently assigned driver;
 * admins read a transcript, read-only and audited. Responses are never cached
 * and message bodies are never logged.
 */
const router: IRouter = Router();

const TICKET_TTL_S = 120;
const STREAM_PAGE = 100;
/** `retry` sent before `closed`: 24 h, so a client that ignores `closed` stays away. */
const CLOSED_RETRY_MS = 24 * 60 * 60 * 1000;

const noStore = (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cache-Control", "no-store");
  next();
};

function sendError(res: Response, error: ChatError): void {
  if (error.body.retryAfter != null) res.setHeader("Retry-After", String(error.body.retryAfter));
  res.status(error.status).json(error.body);
}

function tripIdOf(req: Request, res: Response): number | null {
  const tripId = parseIdParam(req.params.id);
  if (tripId === null) res.status(400).json({ error: "Invalid trip ID" });
  return tripId;
}

function messageIdOf(req: Request, res: Response): number | null {
  const messageId = parseMessageId(String(req.params.messageId ?? ""));
  if (messageId !== null && messageId >= 1) return messageId;
  res.status(400).json({ error: "Invalid message ID" });
  return null;
}

const userOf = (req: Request) => {
  const { id, role } = (req as AuthenticatedRequest).user;
  return { id, role };
};

/** The deleted-account insert guard (0004) raises 23514 for an account deleted mid-request. */
function isDeletedAccountGuard(error: unknown): boolean {
  const value = error as { code?: string; cause?: { code?: string; message?: string }; message?: string };
  const code = value?.code ?? value?.cause?.code;
  const message = value?.message ?? value?.cause?.message ?? "";
  return code === "23514" && message.includes("deleted account");
}

/** Runs a send and answers it: 201 new, 200 replay, or its error. */
async function answerSend(
  req: Request,
  res: Response,
  tripId: number,
  send: () => Promise<SendChatResult>,
): Promise<void> {
  let result;
  try {
    result = await send();
  } catch (error) {
    if (isDeletedAccountGuard(error)) {
      res.status(403).json({ error: "This account is no longer active" });
      return;
    }
    // A failed-query error carries the bound parameters, the message body or
    // photo among them. Rethrow without them so no log ever holds the content.
    const code = (error as { code?: string; cause?: { code?: string } })?.code ??
      (error as { cause?: { code?: string } })?.cause?.code;
    throw Object.assign(new Error("Chat send failed"), { code, tripId });
  }
  if (result.kind === "error") {
    sendError(res, result);
    return;
  }
  const message = toChatMessageView(result.message, userOf(req).id);
  if (result.kind === "replay") {
    res.status(200).json({ message, idempotentReplay: true });
    return;
  }
  res.status(201).json({ message, idempotentReplay: false });
  await result.after();
}

/**
 * POST /api/trips/:id/messages
 * 201 new message; 200 replay of the same clientMessageId (rule 6).
 */
router.post("/trips/:id/messages", noStore, requireAuth, async (req, res): Promise<void> => {
  const tripId = tripIdOf(req, res);
  if (tripId === null) return;
  await answerSend(req, res, tripId, () => sendChatMessage(tripId, userOf(req), req.body));
});

const readPhotoBody = express.raw({ type: "image/jpeg", limit: "1mb", inflate: false });

/** The uploaded bytes, or the chat's own answer for a body that can't be read (the app-wide handler would say 500). */
function readPhoto(req: Request, res: Response): Promise<Buffer | ChatError> {
  return new Promise((resolve) => {
    readPhotoBody(req, res, (error?: unknown) => {
      if (!error) return resolve(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
      const type = (error as { type?: string }).type;
      if (type === "entity.too.large") return resolve(PHOTO_TOO_LARGE);
      resolve(type === "encoding.unsupported" ? PHOTO_TYPE_UNSUPPORTED : PHOTO_INVALID);
    });
  });
}

/**
 * POST /api/trips/:id/messages/photo?clientMessageId=<uuid>
 * The body is the raw JPEG. Who is asking is checked before the photo is read.
 */
router.post("/trips/:id/messages/photo", noStore, requireAuth, chatPhotoLimiter, async (req, res): Promise<void> => {
  const tripId = tripIdOf(req, res);
  if (tripId === null) return;
  const clientMessageId = z.string().uuid().safeParse(req.query.clientMessageId);
  if (!clientMessageId.success) {
    res.status(400).json({ error: "Invalid message", code: "INVALID_MESSAGE" });
    return;
  }
  const user = userOf(req);
  const sender = await chatSenderRole(tripId, user);
  if (sender.kind === "error") {
    sendError(res, sender);
    return;
  }
  const contentType = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  const photo = contentType === "image/jpeg" ? await readPhoto(req, res) : PHOTO_TYPE_UNSUPPORTED;
  if (!Buffer.isBuffer(photo)) {
    sendError(res, photo);
    return;
  }
  await answerSend(req, res, tripId, () => sendChatPhoto(tripId, user, sender.role, clientMessageId.data, photo));
});

/** The picture itself: shown in the app, never kept by it or by anything between. */
function sendPhoto(res: Response, bytes: Buffer): void {
  res
    .status(200)
    .set({
      "Content-Type": "image/jpeg",
      "Content-Length": String(bytes.length),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
    })
    .end(bytes);
}

/** GET /api/trips/:id/messages/:messageId/photo — for whoever sees the message in the chat. */
router.get("/trips/:id/messages/:messageId/photo", noStore, requireAuth, async (req, res): Promise<void> => {
  const tripId = tripIdOf(req, res);
  if (tripId === null) return;
  const messageId = messageIdOf(req, res);
  if (messageId === null) return;
  const result = await chatPhotoFor(tripId, messageId, userOf(req));
  if (result.kind === "error") {
    sendError(res, result);
    return;
  }
  sendPhoto(res, result.bytes);
});

/**
 * GET /api/trips/:id/messages?after=<id>&limit=50 | ?before=<id>
 * Ascending by id. No cursor: the latest page.
 */
router.get("/trips/:id/messages", noStore, requireAuth, async (req, res): Promise<void> => {
  const tripId = tripIdOf(req, res);
  if (tripId === null) return;
  const page = parseChatPage(req.query as Record<string, unknown>);
  if (!page.ok) {
    res.status(400).json({ error: page.error });
    return;
  }
  const result = await fetchChatMessages(tripId, userOf(req), page);
  if (result.kind === "error") {
    sendError(res, result);
    return;
  }
  const { kind: _kind, ...body } = result;
  res.json(body);
});

const ReadBody = z.object({ lastReadId: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) });

/** POST /api/trips/:id/messages/read — monotonic, clamped to the newest message. */
router.post("/trips/:id/messages/read", noStore, requireAuth, async (req, res): Promise<void> => {
  const tripId = tripIdOf(req, res);
  if (tripId === null) return;
  const parsed = ReadBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "lastReadId must be a non-negative integer" });
    return;
  }
  let result;
  try {
    result = await markChatRead(tripId, userOf(req), parsed.data.lastReadId);
  } catch (error) {
    if (isDeletedAccountGuard(error)) {
      res.status(403).json({ error: "This account is no longer active" });
      return;
    }
    throw error;
  }
  if (result.kind === "error") {
    sendError(res, result);
    return;
  }
  res.json({ lastReadId: result.lastReadId });
});

/**
 * POST /api/trips/:id/messages/:messageId/report
 * 201 new chat_report incident; 200 when this user already reported it.
 */
router.post("/trips/:id/messages/:messageId/report", noStore, requireAuth, async (req, res): Promise<void> => {
  const tripId = tripIdOf(req, res);
  if (tripId === null) return;
  const messageId = messageIdOf(req, res);
  if (messageId === null) return;
  let result;
  try {
    result = await reportChatMessage(tripId, messageId, userOf(req));
  } catch (error) {
    if (isDeletedAccountGuard(error)) {
      res.status(403).json({ error: "This account is no longer active" });
      return;
    }
    throw error;
  }
  if (result.kind === "error") {
    sendError(res, result);
    return;
  }
  const { report } = result;
  req.log.info({ reportId: report.id, tripId }, "Chat message reported");
  res.status(result.kind === "created" ? 201 : 200).json({
    report: {
      id: report.id,
      type: report.type,
      severity: report.severity,
      status: report.status,
      tripId: report.tripId,
      tripMessageId: report.tripMessageId,
      createdAt: report.createdAt.toISOString(),
    },
    idempotentReplay: result.kind === "replay",
  });
});

/** GET /api/admin/trips/:id/chat — read-only transcript; every open writes `trip_chat.viewed`. */
router.get("/admin/trips/:id/chat", noStore, requireAuth, requireRole("admin"), async (req, res): Promise<void> => {
  const tripId = tripIdOf(req, res);
  if (tripId === null) return;
  const result = await adminChatTranscript(tripId, userOf(req));
  if (result.kind === "error") {
    sendError(res, result);
    return;
  }
  res.json(result.transcript);
});

/** GET /api/admin/trips/:id/messages/:messageId/photo — every view writes `trip_chat.photo_viewed`. */
router.get(
  "/admin/trips/:id/messages/:messageId/photo",
  noStore,
  requireAuth,
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const tripId = tripIdOf(req, res);
    if (tripId === null) return;
    const messageId = messageIdOf(req, res);
    if (messageId === null) return;
    const result = await adminChatPhoto(tripId, messageId, userOf(req));
    if (result.kind === "error") {
      sendError(res, result);
      return;
    }
    sendPhoto(res, result.bytes);
  },
);

/** POST /api/trips/:id/chat/ticket — a two-minute ticket scoped to this trip's chat. */
router.post("/trips/:id/chat/ticket", noStore, requireAuth, async (req, res): Promise<void> => {
  const tripId = tripIdOf(req, res);
  if (tripId === null) return;
  const user = userOf(req);
  const loaded = await loadChatTrip(db, tripId);
  if (!loaded) {
    res.status(404).json({ error: "Trip not found" });
    return;
  }
  const access = accessFor(loaded.trip, user);
  if (access.kind !== "passenger" && access.kind !== "driver") {
    res.status(access.kind === "not_found" ? 404 : 403).json({ error: "Forbidden", code: "CHAT_FORBIDDEN" });
    return;
  }
  res.json({ ticket: await signChatTicket(user.id, tripId), expiresIn: TICKET_TTL_S });
});

/**
 * GET /api/trips/:id/chat/stream?ticket=<chat ticket>[&after=<id>]
 *
 * Server-Sent Events for one participant. Gap-free reconnect: the stream
 * SUBSCRIBES FIRST, then replays from the DB past `Last-Event-ID` (or
 * `?after`); every later notification only triggers another read past the
 * last id sent, so each message goes out once, in id order. Without either
 * cursor the stream starts after the newest message that existed before it
 * subscribed (review m3), so nothing committed while it opens is skipped.
 * Clients should still pass `?after=<newest id from GET>` on first open.
 *
 * Events:
 *   event: message  id: <message id>  data: <message>
 *   event: read     data: { lastReadId }           (the other side's cursor)
 *   event: closed   data: { reason, closesAt }     (read-only now; the stream ends)
 *   event: ping     data: {}                        (every 25 s; refreshes presence)
 *
 * After `closed` the client must call EventSource.close(); the server also
 * sends a 24 h `retry` first, and a chat that is already closed when the
 * stream opens answers 204, which stops EventSource reconnecting (review m4).
 *
 * Without Redis the stream polls the DB every 3 s instead of subscribing.
 * Each 25 s ping also drains from the cursor, so a lost publish is recovered
 * on the Redis path too (review m2).
 */
router.get("/trips/:id/chat/stream", async (req, res): Promise<void> => {
  const tripId = tripIdOf(req, res);
  if (tripId === null) return;
  res.setHeader("Cache-Control", "no-store");
  const ticket = String(req.query.ticket ?? "");
  if (!ticket) {
    res.status(401).json({ error: "Missing chat ticket" });
    return;
  }

  // Stream state, and the close handler, exist before the first await
  // (review I1): a client that leaves while we are still checking the ticket
  // or the trip must never leave a stream (presence, timers, a Redis
  // connection) running behind it.
  const streamId = randomUUID();
  let ended = false;
  let presenceUserId: string | null = null;
  let lastOtherRead = -1;
  const timers: NodeJS.Timeout[] = [];
  let redisSub: ReturnType<typeof openSubscriber> | null = null;
  const channels = [chatChannel(tripId), tripUpdatesChannel(tripId)];

  const cleanup = () => {
    if (ended) return;
    ended = true;
    for (const timer of timers) clearInterval(timer);
    if (redisSub) {
      const sub = redisSub;
      redisSub = null;
      sub.removeAllListeners("message");
      sub
        .unsubscribe(...channels)
        .catch(() => {})
        .finally(() => sub.disconnect());
    }
    if (presenceUserId) void clearChatPresence(tripId, presenceUserId, streamId);
  };
  // The response closes when the client goes away (or we end it).
  res.on("close", cleanup);
  /** True once the client is gone; runs the cleanup if `close` slipped past. */
  const gone = (): boolean => {
    if (!ended && (res.destroyed || req.socket.destroyed)) cleanup();
    return ended;
  };

  let user: { id: string; role: string };
  try {
    const claims = await verifyChatTicket(ticket);
    if (claims.tripId !== tripId) throw new Error("Ticket is for another trip");
    const [row] = await db
      .select({ id: usersTable.id, role: usersTable.role, isActive: usersTable.isActive })
      .from(usersTable)
      .where(eq(usersTable.id, claims.userId));
    if (gone()) return;
    if (!row || !row.isActive) {
      res.status(401).json({ error: "User not found or inactive" });
      return;
    }
    user = { id: row.id, role: row.role };
  } catch {
    if (gone()) return;
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const loaded = await loadChatTrip(db, tripId);
  if (gone()) return;
  if (!loaded) {
    res.status(404).json({ error: "Trip not found" });
    return;
  }
  const access: ChatAccess = accessFor(loaded.trip, user);
  if (access.kind !== "passenger" && access.kind !== "driver") {
    res.status(access.kind === "not_found" ? 404 : 403).json({ error: "Forbidden", code: "CHAT_FORBIDDEN" });
    return;
  }
  if (!chatWindow(loaded.trip, loaded.now).open) {
    // Read-only already: nothing will stream. 204 stops EventSource for good.
    res.status(204).end();
    return;
  }
  // The trip as last seen; recheck refreshes it (the read pointer follows a rematch, m6).
  let currentTrip = loaded.trip;

  // Live-only start (no cursor): fix it BEFORE subscribing, so a message
  // committed while the subscription opens is still replayed (review m3).
  const requested = resolveStreamCursor(req.header("last-event-id"), req.query.after);
  const cursor = requested ?? (await newestVisibleId(db, tripId, access, user.id)) ?? 0;
  if (gone()) return;

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write("retry: 3000\n: connected\n\n");

  const write = (event: string, data: unknown, id?: number) => {
    if (ended) return;
    res.write(`${id != null ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const finish = (reason: string, closesAt: string | null) => {
    // A long retry first: a client that ignores `closed` won't hammer us.
    if (!ended) res.write(`retry: ${CLOSED_RETRY_MS}\n\n`);
    write("closed", { reason, closesAt });
    cleanup();
    res.end();
  };

  // --- Subscribe first ------------------------------------------------------
  let drain: () => Promise<void> = async () => {};
  let recheck: () => Promise<void> = async () => {};
  let readCheck: (known?: number) => Promise<void> = async () => {};
  const logged = (what: string) => (error: unknown) => logger.warn({ err: error, tripId }, `Chat stream ${what} failed`);

  if (process.env.REDIS_URL && !gone()) {
    try {
      redisSub = openSubscriber(() => channels);
      redisSub.on("message", (channel: string, raw: string) => {
        if (ended) return;
        if (channel === tripUpdatesChannel(tripId)) {
          void recheck().catch(logged("recheck"));
          return;
        }
        if (channel !== chatChannel(tripId)) return;
        const event = parseChatChannelEvent(raw);
        if (event?.type === "message") void drain().catch(logged("drain"));
        else if (event?.type === "read" && event.userId !== user.id) void readCheck(event.lastReadId).catch(logged("read"));
      });
      await redisSub.subscribe(...channels);
    } catch (error) {
      logger.warn({ err: error, tripId }, "Chat stream Redis subscribe failed; polling the DB");
      redisSub?.removeAllListeners("message");
      redisSub?.disconnect();
      redisSub = null;
    }
  }
  // cleanup() disconnects a subscription opened by now, if the client left.
  if (gone()) return;

  // --- Then replay ------------------------------------------------------------
  const drainer = createChatDrainer({
    cursor,
    pageSize: STREAM_PAGE,
    fetchAfter: (after, limit) => fetchVisibleAfter(tripId, access, user.id, after, limit),
    send: (row) => write("message", toChatMessageView(row, user.id), row.id),
  });
  drain = () => drainer.drain();

  readCheck = async (known?: number) => {
    const value = known ?? (await otherReadPointer(currentTrip, access));
    if (value > lastOtherRead) {
      lastOtherRead = value;
      write("read", { lastReadId: value });
    }
  };

  let checking: Promise<void> | null = null;
  recheck = () => {
    checking ??= (async () => {
      const current = await loadChatTrip(db, tripId);
      if (ended) return;
      const now = current?.now ?? new Date();
      const currentAccess = current ? accessFor(current.trip, user) : null;
      if (!current || currentAccess?.kind !== access.kind) {
        finish("reassigned", null);
        return;
      }
      currentTrip = current.trip;
      const window = chatWindow(current.trip, now);
      if (!window.open) {
        // Flush anything committed before the close, then end.
        await drain().catch(logged("drain"));
        finish(window.reason, window.closesAt?.toISOString() ?? null);
        return;
      }
      if (window.closesAt) scheduleClose(window.closesAt.getTime() - now.getTime());
    })().finally(() => {
      checking = null;
    });
    return checking;
  };

  let closeTimerSet = false;
  const scheduleClose = (inMs: number) => {
    if (closeTimerSet || ended) return;
    closeTimerSet = true;
    const timer = setTimeout(() => void recheck().catch(logged("recheck")), Math.max(0, inMs) + 250);
    timers.push(timer);
  };

  try {
    await drain();
    await readCheck();
  } catch (error) {
    logged("replay")(error);
  }
  if (gone()) return;
  await recheck().catch(logged("recheck"));
  if (gone()) return;

  // From here cleanup() clears the presence key; set it before the write so
  // a close during the write is covered too.
  presenceUserId = user.id;
  await markChatPresent(tripId, user.id, streamId);
  if (gone()) {
    // The client left while presence was being written: cleanup() may have
    // run its delete before the SET landed, so delete again.
    void clearChatPresence(tripId, user.id, streamId);
    return;
  }
  timers.push(
    setInterval(() => {
      if (gone()) return;
      write("ping", {});
      void markChatPresent(tripId, user.id, streamId);
      // Safety nets: a lost chat publish (m2) and a missed trip-update
      // publish (cancel, rematch).
      void drain().catch(logged("drain"));
      void recheck().catch(logged("recheck"));
    }, CHAT_PING_INTERVAL_MS),
  );

  if (!redisSub) {
    let polling = false;
    timers.push(
      setInterval(() => {
        if (polling || ended) return;
        polling = true;
        Promise.all([drain(), readCheck(), recheck()])
          .catch(logged("poll"))
          .finally(() => {
            polling = false;
          });
      }, CHAT_DB_POLL_MS),
    );
  }
});

export default router;
