import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { and, asc, desc, eq, gte, inArray } from "drizzle-orm";
import { auditLogsTable, db, fixedLoopPlacesTable as places, fixedLoopReservationRatingsTable as reservationRatings, fixedLoopReservationsTable as reservations, fixedLoopRunsTable as runs, fixedLoopServicesTable as services, loopVehiclesTable } from "@workspace/db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { parseIdParam, parsePagination } from "../lib/http";
import { hopTapLimiter, sensitiveActionLimiter } from "../lib/rate-limit";
import { requireDriverApp } from "../lib/app-variant";
import { DRIVER_FEEDBACK_TAGS } from "../lib/rating-tags";
import { z } from "zod";
import { allocate, availablePlaces, canCancel, ensureRuns, FixedLoopError, getRun, loadService, lockRun, published, releaseReservation, requireOperator, requireRecentRun, reservationsForRun, roadLinesOf, runResponse, serviceResponse, ticketResponse, tooOldFor, type RoadLines } from "../lib/fixed-loop";
import { arriveAtNextStop, checkIn, finishRun } from "../lib/fixed-loop-boarding";
import { HopBody, recordHop, runLoad } from "../lib/fixed-loop-hops";
import { bookPickup, CreatePickupBody } from "../lib/fixed-loop-pickups";
import { manilaDate } from "../lib/manila-time";
import { isIsoDate } from "../lib/iso-date";
import { sendPushToUser } from "../lib/push";
import { publishFixedLoopChange } from "../lib/fixed-loop-live";
import { recordRunDistance, runDriverForStart } from "../lib/trail-distance-db";
import { validateReservationCancel } from "../lib/cancel-reasons";
import { stopsBodyError, UpdateFixedLoopStopsBody } from "../lib/fixed-loop-stops";
import { adminStopsResponse, updateServiceStops } from "../lib/fixed-loop-stops-db";
import { confirmRoadLine, copySavedLoop, rebuildRoadLines, type RoadLineChange } from "../lib/fixed-loop-line-db";

const router: IRouter = Router();
// Inventory, vehicle location and tickets must be refreshed from the server.
router.use('/fixed-loop', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
const safe = (handler: (req: AuthenticatedRequest, res: Response) => Promise<void>) => async (req: Request, res: Response, next: NextFunction) => {
  try { await handler(req as AuthenticatedRequest, res); }
  catch (error) {
    if (error instanceof FixedLoopError) { res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}), ...error.extra }); return; }
    const pgCode = (error as { code?: string; cause?: { code?: string } })?.cause?.code ?? (error as { code?: string })?.code;
    if (pgCode === "23505") { res.status(409).json({ error: "A place or active trip has just changed. Refresh and try again." }); return; }
    next(error);
  }
};
function idParam(value: unknown) {
  const id = parseIdParam(value as string);
  if (id === null) throw new FixedLoopError(400, "Invalid ID.");
  return id;
}
const Index = z.coerce.number().int().min(0).max(30);
const seatNumbers = (capacity: number) => z.array(z.number().int().min(1).max(capacity)).max(capacity).refine(v => new Set(v).size === v.length, "Do not select the same place twice.").default([]);
const Selection = z.object({ seats: seatNumbers(19), standing: seatNumbers(10), requestId: z.string().min(10).max(100) });
// pickupKey/dropoffKey: the stop keys the app showed; a booking is refused if
// the departure's stops changed since (optional for older app builds).
const StopKey = z.string().min(1).max(64).nullish();
const BookingBody = Selection.extend({ runId: z.number().int().positive(), pickupIndex: z.number().int().min(0), dropoffIndex: z.number().int().positive(), pickupKey: StopKey, dropoffKey: StopKey }).refine(b => b.seats.length + b.standing.length > 0, "Choose at least one place.");
const WalkInBody = Selection.extend({ dropoffIndex: z.number().int().positive(), dropoffKey: StopKey }).refine(b => b.seats.length + b.standing.length > 0, "Choose at least one place.");

router.get("/fixed-loop/service", requireAuth, safe(async (_req, res) => { res.json(await serviceResponse()); }));

router.get("/fixed-loop/runs", requireAuth, safe(async (req, res) => {
  const row = await loadService();
  if (!published(row) || !row) { res.json({ runs: [] }); return; }
  const date = typeof req.query.date === "string" ? req.query.date : manilaDate();
  await ensureRuns(row.service, date);
  const departures = await db.select().from(runs).where(and(eq(runs.serviceId, row.service.id), eq(runs.serviceDate, date))).orderBy(asc(runs.departureAt));
  res.json({ runs: departures.map(run => runResponse(run, row.service)) });
}));

router.get("/fixed-loop/runs/:id/availability", requireAuth, safe(async (req, res) => {
  const run = await getRun(idParam(req.params.id));
  const query = z.object({ pickupIndex: Index.default(0), dropoffIndex: Index.default(run.stops.length - 1) }).safeParse(req.query);
  if (!query.success) throw new FixedLoopError(400, "Choose valid pickup and drop-off stops.");
  const service = await loadService();
  if (!published(service) || service?.service.id !== run.serviceId) throw new FixedLoopError(409, "This service is unavailable.");
  res.json({ run: runResponse(run, service.service), pickupIndex: query.data.pickupIndex, dropoffIndex: query.data.dropoffIndex, ...await availablePlaces(db, run, query.data.pickupIndex, query.data.dropoffIndex) });
}));

router.post("/fixed-loop/reservations", requireAuth, requireRole("passenger"), sensitiveActionLimiter, safe(async (req, res) => {
  const body = BookingBody.safeParse(req.body);
  if (!body.success) throw new FixedLoopError(400, body.error.issues[0]?.message ?? "Invalid reservation.");
  const { reservation, serviceId } = await db.transaction(async tx => {
    const run = await lockRun(tx, body.data.runId);
    return { reservation: await allocate(tx, run, req.user.id, body.data, "app"), serviceId: run.serviceId };
  });
  // Published only after the commit, so a refetch can never see the old seats.
  void publishFixedLoopChange(serviceId, body.data.runId);
  res.status(201).json({ reservation });
}));

// Release 2: a place by a point on the road, also on a trip that is running.
router.post("/fixed-loop/pickups", requireAuth, requireRole("passenger"), sensitiveActionLimiter, safe(async (req, res) => {
  const body = CreatePickupBody.safeParse(req.body);
  if (!body.success) throw new FixedLoopError(400, "Choose where to get on, where to get off, and 1 to 10 people.");
  const { reservation, serviceId, replayed } = await bookPickup(req.user.id, body.data);
  if (!replayed) void publishFixedLoopChange(serviceId, body.data.runId);
  res.status(replayed ? 200 : 201).json({ reservation });
}));

router.get("/fixed-loop/reservations", requireAuth, safe(async (req, res) => {
  const { limit, offset } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 50 });
  // active=true: the places still to be used, the next trip first. A trip of an
  // earlier day that never left, or was never ended, is not coming any more.
  const active = req.query.active === "true";
  const rows = await db.select({ reservation: reservations, run: runs }).from(reservations)
    .innerJoin(runs, eq(reservations.runId, runs.id))
    .where(and(eq(reservations.passengerId, req.user.id),
      ...(active ? [inArray(reservations.status, ["confirmed", "boarded"]), inArray(runs.status, ["scheduled", "boarding", "on_route"]), gte(runs.serviceDate, manilaDate())] : [])))
    .orderBy(...(active ? [asc(runs.departureAt)] : [desc(reservations.createdAt)]), desc(reservations.id)).limit(limit).offset(offset);
  const allocations = rows.length ? await db.select().from(places).where(inArray(places.reservationId, rows.map(row=>row.reservation.id))) : [];
  const roads = new Map<number, RoadLines>();
  for (const { run } of rows) if (!roads.has(run.serviceId)) roads.set(run.serviceId, await roadLinesOf(run.serviceId));
  res.json({ reservations: rows.map(row=>ticketResponse(row.reservation, row.run, roads.get(row.run.serviceId)!, allocations.filter(p=>p.reservationId===row.reservation.id))), limit, offset });
}));

router.get("/fixed-loop/reservations/:id", requireAuth, safe(async (req, res) => {
  const [reservation] = await db.select().from(reservations).where(eq(reservations.id, idParam(req.params.id)));
  if (!reservation) throw new FixedLoopError(404, "Reservation not found.");
  const run = await getRun(reservation.runId);
  if (reservation.passengerId !== req.user.id) {
    await requireOperator(req.user, run);
    requireRecentRun(req.user, run);
  }
  const allocations = await db.select().from(places).where(eq(places.reservationId, reservation.id));
  res.json({ reservation: ticketResponse(reservation, run, await roadLinesOf(run.serviceId), allocations) });
}));

router.post("/fixed-loop/reservations/:id/cancel", requireAuth, safe(async (req, res) => {
  const id = idParam(req.params.id);
  const [original] = await db.select().from(reservations).where(eq(reservations.id, id));
  if (!original || original.passengerId !== req.user.id) throw new FixedLoopError(404, "Reservation not found.");
  // Part 23: an optional reason; the e-jeep driver sees it on the manifest but doesn't act on it.
  const body = z.object({ reason: z.string().max(64).nullish(), details: z.string().max(1000).nullish() }).safeParse(req.body ?? {});
  const reason = body.success ? validateReservationCancel(body.data) : { ok: false as const, error: "Choose one of the listed reasons." };
  // A replay of an already-cancelled reservation answers 200 whatever the body (review m10).
  if (!reason.ok && original.status !== "cancelled") throw new FixedLoopError(400, reason.error);
  const roads = await roadLinesOf((await getRun(original.runId)).serviceId);
  const result = await db.transaction(async tx => {
    const run = await lockRun(tx, original.runId);
    const [reservation] = await tx.select().from(reservations).where(eq(reservations.id, id));
    if (!reservation) throw new FixedLoopError(404, "Reservation not found.");
    let cancelled = reservation;
    if (reservation.status !== "cancelled") {
      if (!reason.ok) throw new FixedLoopError(400, reason.error);
      if (!canCancel(reservation, run)) throw new FixedLoopError(409, "This reservation can no longer be cancelled in the app. Contact the operator.");
      await releaseReservation(tx, id, "cancelled");
      const [withReason] = await tx.update(reservations)
        .set({ cancelReasonCode: reason.reasonCode, cancelDetails: reason.details })
        .where(eq(reservations.id, id)).returning();
      cancelled = withReason!;
      await tx.insert(auditLogsTable).values({ actorUserId: req.user.id, action: "fixed_loop.cancelled", metadata: { reservationId: id, runId: run.id, reason: reason.reasonCode } });
    }
    const allocations = await tx.select().from(places).where(eq(places.reservationId, id));
    return { ticket: ticketResponse({ ...cancelled, status: "cancelled" }, run, roads, allocations), serviceId: run.serviceId, runId: run.id };
  });
  void publishFixedLoopChange(result.serviceId, result.runId);
  res.json({ reservation: result.ticket });
}));

const RateReservationBody = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(500).optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(5).default([]),
});

router.post("/fixed-loop/reservations/:id/rate", requireAuth, requireRole("passenger"), safe(async (req, res) => {
  const id = idParam(req.params.id);
  const body = RateReservationBody.safeParse(req.body);
  if (!body.success) throw new FixedLoopError(400, body.error.message);
  if (body.data.tags.some(tag => !DRIVER_FEEDBACK_TAGS.has(tag))) throw new FixedLoopError(400, "One or more feedback tags are invalid");
  const [reservation] = await db.select().from(reservations).where(eq(reservations.id, id));
  if (!reservation) throw new FixedLoopError(404, "Reservation not found.");
  if (reservation.passengerId !== req.user.id) throw new FixedLoopError(403, "Forbidden");
  if (reservation.status !== "completed") throw new FixedLoopError(400, "Reservation not available for rating");
  const run = await getRun(reservation.runId);
  const [saved] = await db.insert(reservationRatings).values({
    reservationId: id, passengerId: req.user.id, driverId: run.driverId ?? null,
    rating: body.data.rating, comment: body.data.comment, tags: body.data.tags,
  }).onConflictDoNothing({ target: reservationRatings.reservationId }).returning();
  if (!saved) throw new FixedLoopError(409, "You have already rated this trip");
  res.status(201).json({ rating: saved });
}));

router.get("/fixed-loop/operator/runs", requireAuth, requireRole("driver", "admin"), requireDriverApp("ejeep-driver"), safe(async (req, res) => {
  const row = await loadService();
  if (!row || (req.user.role === "driver" && row.driverId !== req.user.id)) { res.json({ service: null, runs: [] }); return; }
  const date = typeof req.query.date === "string" ? req.query.date : manilaDate();
  if (!isIsoDate(date)) throw new FixedLoopError(400, "Choose a valid date.");
  // Past dates are read only (no run creation): the driver app reads
  // yesterday's runs to see one still on the road after Manila midnight.
  if (date >= manilaDate()) await ensureRuns(row.service, date);
  const departures = await db.select().from(runs).where(and(eq(runs.serviceId, row.service.id), eq(runs.serviceDate, date))).orderBy(asc(runs.departureAt));
  res.json({ service: { id: row.service.id, name: row.service.name, unitLabel: row.service.unitLabel, enabled: row.service.enabled }, runs: departures.map(run => runResponse(run, row.service)) });
}));

// Read-only history for the admin dashboard: any Manila service date, no run creation.
router.get("/admin/fixed-loop/runs", requireAuth, requireRole("admin"), safe(async (req, res) => {
  const date = typeof req.query.date === "string" ? req.query.date : manilaDate();
  if (!isIsoDate(date)) throw new FixedLoopError(400, "Choose a valid date.");
  const row = await loadService();
  if (!row) { res.json({ runs: [] }); return; }
  const departures = await db.select().from(runs).where(and(eq(runs.serviceId, row.service.id), eq(runs.serviceDate, date))).orderBy(asc(runs.departureAt));
  res.json({ runs: departures.map(run => runResponse(run, row.service)) });
}));

// E-jeep stops editor (admin dashboard). Municipal admins are not included:
// requireRole("admin") admits only provincial admins and superadmins.
router.get("/admin/fixed-loop/service", requireAuth, requireRole("admin"), safe(async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(await adminStopsResponse());
}));

router.put("/admin/fixed-loop/service/stops", requireAuth, requireRole("admin"), safe(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const body = UpdateFixedLoopStopsBody.safeParse(req.body);
  if (!body.success) throw new FixedLoopError(400, stopsBodyError(body.error));
  const saved = await updateServiceStops(req.user.id, body.data);
  // After the commit, one message for the whole service (runId 0): every open
  // app refetches all e-jeep data on any change message, so one per switched
  // departure (up to 112) would only repeat the same refetch. The service
  // stops (routes tab) changed even when no departure switched.
  if (saved.changed) void publishFixedLoopChange(saved.service.id, 0);
  res.json({ service: saved.service, changed: saved.changed, departuresUpdated: saved.departuresUpdated, departuresKept: saved.departuresKept });
}));

// The e-jeep's road line (release 2). Passengers can pick a spot on the road
// only after an admin said "Yes, this is the road" for that direction.
function sendRoadLine(res: Response, { service, changed }: RoadLineChange) {
  if (changed) void publishFixedLoopChange(service.id, 0);
  res.setHeader("Cache-Control", "no-store");
  res.json({ service });
}

router.post("/admin/fixed-loop/service/road-line/from-saved-loop", requireAuth, requireRole("admin"), safe(async (req, res) => {
  sendRoadLine(res, await copySavedLoop(req.user.id));
}));

router.post("/admin/fixed-loop/service/road-line/rebuild", requireAuth, requireRole("admin"), safe(async (req, res) => {
  sendRoadLine(res, await rebuildRoadLines(req.user.id));
}));

const ConfirmRoadLineBody = z.object({ direction: z.enum(["outbound", "return"]), builtAt: z.string().min(1).max(64) });
router.post("/admin/fixed-loop/service/road-line/confirm", requireAuth, requireRole("admin"), safe(async (req, res) => {
  const body = ConfirmRoadLineBody.safeParse(req.body);
  if (!body.success) throw new FixedLoopError(400, "Choose a direction and send the line that you checked.");
  sendRoadLine(res, await confirmRoadLine(req.user.id, body.data.direction, body.data.builtAt));
}));

router.get("/fixed-loop/runs/:id/manifest", requireAuth, requireRole("driver", "admin"), requireDriverApp("ejeep-driver"), safe(async (req, res) => {
  const found = await getRun(idParam(req.params.id));
  const { id, serviceId } = found;
  await requireOperator(req.user, found);
  requireRecentRun(req.user, found);
  res.setHeader("Cache-Control", "no-store");
  const roads = await roadLinesOf(serviceId);
  const driverView = req.query.view === "driver";
  // One moment for all three: the driver's phone adds its waiting taps to this count.
  res.json(await db.transaction(async tx => {
    const run = await getRun(id, tx);
    return { run: runResponse(run, roads), reservations: await reservationsForRun(tx, run, roads, driverView), load: await runLoad(tx, run) };
  }, { isolationLevel: "repeatable read", accessMode: "read only" }));
}));

// Release 2: one person hopped on or got off, anywhere on the trip.
router.post("/fixed-loop/runs/:id/hops", requireAuth, requireRole("driver", "admin"), requireDriverApp("ejeep-driver"), hopTapLimiter, safe(async (req, res) => {
  const run = await getRun(idParam(req.params.id));
  await requireOperator(req.user, run);
  const body = HopBody.safeParse(req.body);
  if (!body.success) throw new FixedLoopError(400, "Send the tap as { tapId, kind: \"on\" or \"off\" }.");
  const answer = await recordHop(run.id, req.user.id, body.data);
  if (!answer.replayed) void publishFixedLoopChange(run.serviceId, run.id);
  res.json(answer);
}));

router.post("/fixed-loop/runs/:id/walk-ins", requireAuth, requireRole("driver", "admin"), requireDriverApp("ejeep-driver"), sensitiveActionLimiter, safe(async (req, res) => {
  const run = await getRun(idParam(req.params.id));
  await requireOperator(req.user, run);
  const body = WalkInBody.safeParse(req.body);
  if (!body.success) throw new FixedLoopError(400, body.error.issues[0]?.message ?? "Invalid places.");
  const reservation = await db.transaction(async tx => {
    const current = await lockRun(tx, run.id);
    return allocate(tx, current, req.user.id, { ...body.data, pickupIndex: current.currentStopIndex }, "walk_in");
  });
  void publishFixedLoopChange(run.serviceId, run.id);
  res.status(201).json({ reservation });
}));

router.post("/fixed-loop/reservations/:id/check-in", requireAuth, requireRole("driver", "admin"), requireDriverApp("ejeep-driver"), safe(async (req, res) => {
  const body = z.object({ action: z.enum(["board", "no_show"]) }).safeParse(req.body);
  if (!body.success) throw new FixedLoopError(400, "Choose board or no-show.");
  const [original] = await db.select().from(reservations).where(eq(reservations.id, idParam(req.params.id)));
  if (!original) throw new FixedLoopError(404, "Reservation not found.");
  const run = await getRun(original.runId);
  await requireOperator(req.user, run);
  const roads = await roadLinesOf(run.serviceId);
  const result = await db.transaction(async tx => {
    const current = await lockRun(tx, run.id);
    const [reservation] = await tx.select().from(reservations).where(eq(reservations.id, original.id));
    const { reservation: saved, changed } = await checkIn(tx, current, reservation!, body.data.action, req.user.id);
    const allocations = await tx.select().from(places).where(eq(places.reservationId, saved.id));
    return { ticket: ticketResponse(saved, current, roads, allocations), changed };
  });
  if (result.changed) void publishFixedLoopChange(run.serviceId, run.id);
  const { ticket } = result;
  // A late tap for an old trip still gets its yes, without the points on the map.
  const noPoint = { lat: null, lon: null };
  const old = tooOldFor(req.user, run) && { pickup: { ...ticket.pickup, ...noPoint }, dropoff: { ...ticket.dropoff, ...noPoint } };
  res.json({ reservation: { ...ticket, ...old } });
}));

router.post("/fixed-loop/runs/:id/control", requireAuth, requireRole("driver", "admin"), requireDriverApp("ejeep-driver"), safe(async (req, res) => {
  const run = await getRun(idParam(req.params.id));
  await requireOperator(req.user, run);
  const body = z.object({ action: z.enum(["boarding", "start", "next_stop", "cancel", "finish"]), expectedStopIndex: z.number().int().min(0).optional(), confirmAlighted: z.boolean().optional(), keepBoarded: z.boolean().optional() }).safeParse(req.body);
  if (!body.success) throw new FixedLoopError(400, "Invalid trip action.");
  /** Passenger -> their ticket, for the push after a cancelled trip. */
  const cancelledTickets = new Map<string, number>();
  let ended = false;
  const updated = await db.transaction(async tx => {
    // Serialize lifecycle changes across this one vehicle before locking its run.
    const [service] = await tx.select().from(services).where(eq(services.id, run.serviceId)).for("update");
    const current = await lockRun(tx, run.id);
    const action = body.data.action;
    if (action === "cancel") {
      if (current.status === "cancelled") return current;
      if (current.status === "completed") throw new FixedLoopError(409, "A completed trip cannot be cancelled.");
      const active = await tx.select().from(reservations).where(and(eq(reservations.runId, current.id), inArray(reservations.status, ["confirmed", "boarded"])));
      if (active.some(r=>r.status === "boarded") && !body.data.confirmAlighted) throw new FixedLoopError(409, "Confirm that all onboard passengers have alighted before cancelling this trip.");
      for (const { id, passengerId } of active) if (passengerId && !cancelledTickets.has(passengerId)) cancelledTickets.set(passengerId, id);
      for (const reservation of active) await releaseReservation(tx, reservation.id, "cancelled");
      const [cancelled] = await tx.update(runs).set({ status: "cancelled", endedAt: new Date() }).where(eq(runs.id, current.id)).returning();
      if (["boarding", "on_route"].includes(current.status)) await tx.update(loopVehiclesTable).set({ status: "idle", updatedAt: new Date() }).where(eq(loopVehiclesTable.id, current.vehicleId));
      await tx.insert(auditLogsTable).values({ actorUserId: req.user.id, action: "fixed_loop.run_cancelled", metadata: { runId: current.id } });
      return cancelled!;
    }
    if (action === "finish") {
      const finished = await finishRun(tx, current, req.user.id, body.data.confirmAlighted === true);
      ended = current.status !== "completed";
      return finished;
    }
    // The answer to an earlier "Arrived" got lost: that arrival is saved already.
    if (action === "next_stop" && current.status === "completed" && (body.data.expectedStopIndex ?? Infinity) < current.currentStopIndex) return current;
    if (!service?.enabled || ["cancelled", "completed"].includes(current.status)) throw new FixedLoopError(409, "This trip is unavailable.");
    if (action === "boarding" || action === "start") {
      if (current.serviceDate !== manilaDate() || Date.now() < current.departureAt.getTime() - 30 * 60_000) throw new FixedLoopError(409, "Open boarding within 30 minutes of this departure on its scheduled date.");
      if (action === "start" && Date.now() < current.departureAt.getTime()) throw new FixedLoopError(409, "Wait until the published departure time before starting.");
      if (current.status === "on_route" && action === "boarding") throw new FixedLoopError(409, "The trip has already departed.");
      const status = action === "boarding" ? "boarding" : "on_route";
      let startFields = {};
      if (action === "start") {
        const [vehicle] = await tx.select({ driverId: loopVehiclesTable.driverId }).from(loopVehiclesTable).where(eq(loopVehiclesTable.id, current.vehicleId));
        startFields = { startedAt: current.startedAt ?? new Date(), driverId: current.driverId ?? runDriverForStart(req.user, vehicle?.driverId ?? null) };
      }
      const [saved] = await tx.update(runs).set({ status, ...startFields }).where(eq(runs.id, current.id)).returning();
      await tx.update(loopVehiclesTable).set({ status: status === "on_route" ? "on_route" : "idle", updatedAt: new Date() }).where(eq(loopVehiclesTable.id, current.vehicleId));
      await tx.insert(auditLogsTable).values({ actorUserId: req.user.id, action: `fixed_loop.${action}`, metadata: { runId: current.id } });
      return saved!;
    }
    if (current.status !== "on_route" || body.data.expectedStopIndex !== current.currentStopIndex) throw new FixedLoopError(409, "The current stop changed. Refresh the manifest before advancing.");
    const moved = await arriveAtNextStop(tx, current, req.user.id, body.data.keepBoarded === true);
    ended = moved.status === "completed";
    return moved;
  });
  void publishFixedLoopChange(run.serviceId, run.id);
  if (ended) void recordRunDistance(updated.id);
  for (const [userId, reservationId] of cancelledTickets) {
    void sendPushToUser(userId, { title: "E-jeep departure cancelled", body: `${run.unitLabel}: your scheduled departure was cancelled. Open your reservation for details.`, data: { type: "fixed_loop_cancelled", runId: run.id, reservationId } }).catch(error => req.log.warn({ error }, "Fixed-loop cancellation notification failed"));
  }
  res.json({ run: runResponse(updated, await roadLinesOf(run.serviceId)) });
}));

export default router;
