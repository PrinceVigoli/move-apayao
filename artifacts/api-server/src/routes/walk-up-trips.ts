import { Router, type IRouter, type Response } from "express";
import { z } from "zod";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { requireDriverApp } from "../lib/app-variant";
import { parseIdParam } from "../lib/http";
import { shiftCheckRequiredBody } from "../lib/shift-check";
import { CompleteWalkUpBody, StartWalkUpBody, WALK_UP_MAX_FARE } from "../lib/walk-up";
import {
  finishWalkUp,
  forceCloseWalkUp,
  loadOpenWalkUp,
  startWalkUp,
  walkUpView,
} from "../lib/walk-up-db";

/**
 * Walk-up trips (Part 11): a passenger without the app boards at a terminal
 * and the c-trike driver records the trip. C-trike only, like the trip actions.
 */
const router: IRouter = Router();

const driverOnly = [requireAuth, requireRole("driver"), requireDriverApp("trike-driver")];

/** POST /api/drivers/walk-up-trips — start one (idempotent on clientRequestId). */
router.post("/drivers/walk-up-trips", ...driverOnly, async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;
  const parsed = StartWalkUpBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Choose 1 to 6 passengers." });
    return;
  }
  const result = await startWalkUp(authReq.user.id, parsed.data);
  switch (result.kind) {
    case "not_trike":
      res.status(403).json({ error: "Walk-up trips are for c-trike drivers." });
      return;
    case "offline":
      res.status(409).json({ error: "Go online to start a walk-up trip." });
      return;
    case "shift_check_required":
      res.status(409).json(shiftCheckRequiredBody());
      return;
    case "active_trip":
      res.status(409).json({ error: "Finish your current trip before starting a walk-up trip." });
      return;
    case "open_walk_up":
      res.status(409).json({ error: "You already have a walk-up trip in progress." });
      return;
    case "replay":
      res.status(200).json({ walkUp: walkUpView(result.walkUp), idempotentReplay: true });
      return;
    case "started":
      await result.after();
      res.status(201).json({ walkUp: walkUpView(result.walkUp) });
      return;
  }
});

/** GET /api/drivers/walk-up-trips/current — the open walk-up, or null. */
router.get("/drivers/walk-up-trips/current", ...driverOnly, async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;
  const open = await loadOpenWalkUp(authReq.user.id);
  res.json({ walkUp: open ? walkUpView(open) : null });
});

async function finish(
  req: AuthenticatedRequest,
  res: Response,
  target: "completed" | "cancelled",
  fare: number | null,
): Promise<void> {
  const walkUpId = parseIdParam(req.params.id);
  if (walkUpId === null) {
    res.status(400).json({ error: "Invalid walk-up trip ID" });
    return;
  }
  const result = await finishWalkUp(req.user.id, walkUpId, target, fare);
  if (result.kind === "not_found") {
    res.status(404).json({ error: "Walk-up trip not found" });
    return;
  }
  if (result.kind === "conflict") {
    res.status(409).json({
      error:
        result.walkUp.status === "completed"
          ? "This walk-up trip is already completed."
          : "This walk-up trip was cancelled.",
      walkUp: walkUpView(result.walkUp),
    });
    return;
  }
  res.json({
    walkUp: walkUpView(result.walkUp),
    ...(result.kind === "replay" ? { idempotentReplay: true } : {}),
  });
}

/** POST /api/drivers/walk-up-trips/:id/complete — `{ fare }`, measures the GPS distance. */
router.post("/drivers/walk-up-trips/:id/complete", ...driverOnly, async (req, res): Promise<void> => {
  const parsed = CompleteWalkUpBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: `Enter the fare collected (₱0–₱${WALK_UP_MAX_FARE}).` });
    return;
  }
  await finish(req as AuthenticatedRequest, res, "completed", parsed.data.fare);
});

/** POST /api/drivers/walk-up-trips/:id/cancel */
router.post("/drivers/walk-up-trips/:id/cancel", ...driverOnly, async (req, res): Promise<void> => {
  await finish(req as AuthenticatedRequest, res, "cancelled", null);
});

const ForceCloseWalkUpBody = z
  .object({
    outcome: z.enum(["completed", "cancelled"]),
    reason: z.string().trim().min(5).max(300),
    fare: z.number().finite().min(0).max(WALK_UP_MAX_FARE).optional(),
  })
  .refine((body) => body.outcome !== "completed" || body.fare !== undefined, {
    message: "A completed walk-up needs the fare.",
    path: ["fare"],
  });

/** POST /api/admin/walk-up-trips/:id/force-close — stuck walk-up (D3). */
router.post(
  "/admin/walk-up-trips/:id/force-close",
  requireAuth,
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const walkUpId = parseIdParam(req.params.id);
    const parsed = ForceCloseWalkUpBody.safeParse(req.body);
    if (walkUpId === null || !parsed.success) {
      res.status(400).json({
        error: "Choose an outcome, give a reason (5–300 characters), and the fare for a completed walk-up.",
      });
      return;
    }
    const fare = parsed.data.fare === undefined ? null : Math.round(parsed.data.fare * 100) / 100;
    const result = await forceCloseWalkUp(authReq.user.id, walkUpId, {
      outcome: parsed.data.outcome,
      reason: parsed.data.reason,
      fare,
    });
    if (result.kind === "not_found") {
      res.status(404).json({ error: "Walk-up trip not found" });
      return;
    }
    if (result.kind === "conflict") {
      res.status(409).json({ error: "This walk-up trip is already finished." });
      return;
    }
    res.json({
      walkUp: walkUpView(result.walkUp),
      ...(result.kind === "replay" ? { idempotentReplay: true } : {}),
    });
  },
);

export default router;
