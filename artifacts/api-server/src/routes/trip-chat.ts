import { randomUUID } from "node:crypto";
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, usersTable } from "@workspace/db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { parseIdParam } from "../lib/http";
import { logger } from "../lib/logger";
import { getRedisSub } from "../lib/redis";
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
} from "../lib/chat-db";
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

/**
 * POST /api/trips/:id/messages
 * 201 new message; 200 replay of the same clientMessageId (rule 6).
 */
router.post("/trips/:id/messages", noStore, requireAuth, async (req, res): Promise<void> => {
  const tripId = tripIdOf(req, res);
  if (tripId === null) return;
  const user = userOf(req);
  let result;
  try {
    result = await sendChatMessage(tripId, user, req.body);
  } catch (error) {
    if (isDeletedAccountGuard(error)) {
      res.status(403).json({ error: "This account is no longer active" });
      return;
    }
    // A failed-query error carries the bound parameters, the message body
    // among them. Rethrow without them so no log ever holds the text.
    const code = (error as { code?: string; cause?: { code?: string } })?.code ??
      (error as { cause?: { code?: string } })?.cause?.code;
    throw Object.assign(new Error("Chat send failed"), { code, tripId });
  }
  if (result.kind === "error") {
    sendError(res, result);
    return;
  }
  const message = toChatMessageView(result.message, user.id);
  if (result.kind === "replay") {
    res.status(200).json({ message, idempotentReplay: true });
    return;
  }
  res.status(201).json({ message, idempotentReplay: false });
  await result.after();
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
  const messageId = parseMessageId(String(req.params.messageId ?? ""));
  if (messageId === null || messageId < 1) {
    res.status(400).json({ error: "Invalid message ID" });
    return;
  }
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
 * cursor the stream is live-only from the newest message.
 *
 * Events:
 *   event: message  id: <message id>  data: <message>
 *   event: read     data: { lastReadId }           (the other side's cursor)
 *   event: closed   data: { reason, closesAt }     (read-only now; the stream ends)
 *   event: ping     data: {}                        (every 25 s; refreshes presence)
 *
 * Without Redis the stream polls the DB every 3 s instead of subscribing.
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

  let user: { id: string; role: string };
  try {
    const claims = await verifyChatTicket(ticket);
    if (claims.tripId !== tripId) throw new Error("Ticket is for another trip");
    const [row] = await db
      .select({ id: usersTable.id, role: usersTable.role, isActive: usersTable.isActive })
      .from(usersTable)
      .where(eq(usersTable.id, claims.userId));
    if (!row || !row.isActive) {
      res.status(401).json({ error: "User not found or inactive" });
      return;
    }
    user = { id: row.id, role: row.role };
  } catch {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const loaded = await loadChatTrip(db, tripId);
  if (!loaded) {
    res.status(404).json({ error: "Trip not found" });
    return;
  }
  const access: ChatAccess = accessFor(loaded.trip, user);
  if (access.kind !== "passenger" && access.kind !== "driver") {
    res.status(access.kind === "not_found" ? 404 : 403).json({ error: "Forbidden", code: "CHAT_FORBIDDEN" });
    return;
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write("retry: 3000\n: connected\n\n");

  const streamId = randomUUID();
  let ended = false;
  let lastOtherRead = -1;
  const timers: NodeJS.Timeout[] = [];
  let redisSub: ReturnType<typeof getRedisSub> | null = null;
  const channels = [chatChannel(tripId), tripUpdatesChannel(tripId)];

  const write = (event: string, data: unknown, id?: number) => {
    if (ended) return;
    res.write(`${id != null ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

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
    void clearChatPresence(tripId, user.id, streamId);
  };
  // The response closes when the client goes away (or we end it).
  res.on("close", cleanup);

  const finish = (reason: string, closesAt: string | null) => {
    write("closed", { reason, closesAt });
    cleanup();
    res.end();
  };

  // --- Subscribe first ------------------------------------------------------
  let drain: () => Promise<void> = async () => {};
  let recheck: () => Promise<void> = async () => {};
  let readCheck: (known?: number) => Promise<void> = async () => {};
  const logged = (what: string) => (error: unknown) => logger.warn({ err: error, tripId }, `Chat stream ${what} failed`);

  if (process.env.REDIS_URL) {
    try {
      redisSub = getRedisSub().duplicate();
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
  if (ended) return;

  // --- Then replay ------------------------------------------------------------
  const cursor =
    resolveStreamCursor(req.header("last-event-id"), req.query.after) ??
    (await newestVisibleId(db, tripId, access, user.id)) ??
    0;
  const drainer = createChatDrainer({
    cursor,
    pageSize: STREAM_PAGE,
    fetchAfter: (after, limit) => fetchVisibleAfter(tripId, access, user.id, after, limit),
    send: (row) => write("message", toChatMessageView(row, user.id), row.id),
  });
  drain = () => drainer.drain();

  readCheck = async (known?: number) => {
    const value = known ?? (await otherReadPointer(loaded.trip, access));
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
  if (ended) return;
  await recheck().catch(logged("recheck"));
  if (ended) return;

  await markChatPresent(tripId, user.id, streamId);
  if (ended) {
    // The client left while presence was being written.
    void clearChatPresence(tripId, user.id, streamId);
    return;
  }
  timers.push(
    setInterval(() => {
      write("ping", {});
      void markChatPresent(tripId, user.id, streamId);
      // A safety net for a missed trip-update publish (cancel, rematch).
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
