import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { signFixedLoopTicket, verifyFixedLoopTicket } from "../lib/tokens";
import { loadService, published, serviceResponse } from "../lib/fixed-loop";
import { getFixedLoopHub, type HubListener, type LiveLocation } from "../lib/fixed-loop-live";
import { logger } from "../lib/logger";

/**
 * Live e-jeep stream (Server-Sent Events).
 *
 *   event: location  data: { lat, lon, ts, source }  vehicle moved
 *   event: changed   data: { runId }                 refetch; the stream carries no seat data
 *   event: ping      data: {}                        keep-alive
 *   event: end       data: { reason }                closing; client reconnects with a new ticket
 */
const router: IRouter = Router();

const RECHECK_MS = 10_000;
const HEARTBEAT_MS = 25_000;
const MAX_STREAM_MS = 15 * 60_000;

router.post("/fixed-loop/stream/ticket", requireAuth, async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;
  res.setHeader("Cache-Control", "no-store");
  res.json({ ticket: await signFixedLoopTicket(authReq.user.id), expiresIn: 120 });
});

router.get("/fixed-loop/stream", async (req, res): Promise<void> => {
  const ticket = String(req.query.ticket ?? "");
  if (!ticket) {
    res.status(401).json({ error: "Missing ticket" });
    return;
  }
  try {
    const { userId } = await verifyFixedLoopTicket(ticket);
    const [user] = await db.select({ isActive: usersTable.isActive }).from(usersTable).where(eq(usersTable.id, userId));
    if (!user?.isActive) throw new Error("inactive");
  } catch {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write(": connected\n\n");

  let closed = false;
  const send = (event: string, data: unknown) => {
    if (closed) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  let row: Awaited<ReturnType<typeof loadService>> | null = null;
  try { row = await loadService(); } catch (err) { logger.warn({ err }, "fixed-loop stream service lookup failed"); }
  if (!row || !published(row)) {
    send("end", { reason: "no_service" });
    res.end();
    return;
  }

  const hub = getFixedLoopHub();
  let lastTs = 0;
  // Live phone fixes are forwarded only while the server would show the
  // vehicle at all (on shift, recent fix): the same rule as the service endpoint.
  let locationAllowed = false;
  const sendLocation = (loc: LiveLocation, source: "smartphone_gps" | "server") => {
    if (loc.ts <= lastTs) return; // never move the marker backwards in time
    lastTs = loc.ts;
    send("location", { lat: loc.lat, lon: loc.lon, ts: loc.ts, source });
  };

  const listener: HubListener = {
    serviceId: row.service.id,
    driverId: row.driverId,
    onChanged: (runId) => send("changed", { runId }),
    onLocation: (loc) => {
      if (locationAllowed) sendLocation(loc, "smartphone_gps");
    },
  };
  const removeListener = hub.addListener(listener);

  let checking = false;
  const recheck = async () => {
    if (closed || checking) return;
    checking = true;
    try {
      const current = await loadService();
      if (!published(current) || !current || current.service.id !== listener.serviceId) {
        send("end", { reason: "no_service" });
        cleanup();
        res.end();
        return;
      }
      if (current.driverId !== listener.driverId) {
        listener.driverId = current.driverId;
        lastTs = 0;
        await hub.setWatchedDriver(current.driverId);
        send("changed", { runId: 0 });
      }
      const { service } = await serviceResponse();
      locationAllowed = !!service?.location;
      if (service?.location) {
        sendLocation({ lat: service.location.lat, lon: service.location.lon, ts: Date.parse(service.location.updatedAt) }, "server");
      }
    } catch (err) {
      logger.warn({ err }, "fixed-loop stream re-check failed");
    } finally {
      checking = false;
    }
  };

  const recheckTimer = setInterval(() => void recheck(), RECHECK_MS);
  const heartbeat = setInterval(() => send("ping", {}), HEARTBEAT_MS);
  const rotate = setTimeout(() => {
    send("end", { reason: "rotate" });
    cleanup();
    res.end();
  }, MAX_STREAM_MS);

  function cleanup() {
    if (closed) return;
    closed = true;
    clearInterval(recheckTimer);
    clearInterval(heartbeat);
    clearTimeout(rotate);
    removeListener();
  }
  req.on("close", cleanup);

  await hub.setWatchedDriver(row.driverId);
  await recheck();
});

export default router;
