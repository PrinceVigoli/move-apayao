import { Router, type IRouter } from "express";
import { z } from "zod";
import { FIXED_LOOP_CANCEL_REASONS } from "@workspace/db/schema";
import { cancelRuns, endRun, restoreRuns } from "../lib/ejeep-cancel";
import { ejeepDay } from "../lib/ejeep-day";
import { changeEjeepDriver, otherEjeepDrivers } from "../lib/ejeep-driver";
import { switchEjeep } from "../lib/ejeep-switch";
import { FixedLoopError } from "../lib/fixed-loop";
import { requireAuth, requireRole } from "../middlewares/auth";
import { noStore } from "./etrike";
import { safe } from "./fixed-loop";

/**
 * The page "E-jeep" of the office: one day of trips, cancel, bring back, end,
 * the driver and the switch. Only provincial admins and superadmins: a
 * municipal admin gets 403. Never cached: names and phone numbers of people
 * whom no message reaches.
 */
const router: IRouter = Router();
const admin = [noStore, requireAuth, requireRole("admin")];

/** Seven days of 16 departures. */
const MAX_TRIPS = 112;
const RunId = z.number().int().min(1).max(2_147_483_647);
const says = (message: string) => ({ errorMap: () => ({ message }) });
const RunIds = z.array(RunId, says("Choose at least one trip.")).min(1, "Choose at least one trip.").max(MAX_TRIPS, `Choose ${MAX_TRIPS} trips at most.`);
const Reason = z.enum(FIXED_LOOP_CANCEL_REASONS, says("Choose one of the listed reasons."));

function bodyOf<T extends z.ZodTypeAny>(schema: T, body: unknown): z.output<T> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new FixedLoopError(400, parsed.error.issues[0]?.message ?? "Invalid request.");
  return parsed.data;
}

router.get("/admin/fixed-loop/day", ...admin, safe(async (req, res) => {
  res.json(await ejeepDay(typeof req.query.date === "string" ? req.query.date : undefined));
}));

router.get("/admin/fixed-loop/drivers", ...admin, safe(async (_req, res) => {
  res.json({ items: await otherEjeepDrivers() });
}));

const DriverId = z.string(says("Choose a driver.")).uuid("Choose a driver.");
const DriverBody = z.object({ driverId: DriverId, expectedDriverId: DriverId });
router.put("/admin/fixed-loop/driver", ...admin, safe(async (req, res) => {
  res.json(await changeEjeepDriver(req.user.id, bodyOf(DriverBody, req.body)));
}));

const CancelBody = z.object({ runIds: RunIds, reason: Reason });
router.post("/admin/fixed-loop/cancel", ...admin, safe(async (req, res) => {
  res.json(await cancelRuns(req.user.id, bodyOf(CancelBody, req.body)));
}));

const RestoreBody = z.object({ runIds: RunIds });
router.post("/admin/fixed-loop/restore", ...admin, safe(async (req, res) => {
  res.json(await restoreRuns(req.user.id, bodyOf(RestoreBody, req.body).runIds));
}));

const EndBody = z.object({ how: z.enum(["arrived", "cannot_go_on"], says("Choose how the trip ended.")), reason: Reason.nullish() })
  .refine(({ how, reason }) => how === "arrived" || reason != null, "Choose one of the listed reasons.");
router.post("/admin/fixed-loop/runs/:id/end", ...admin, safe(async (req, res) => {
  const id = RunId.safeParse(Number(req.params.id));
  if (!id.success) throw new FixedLoopError(400, "Invalid ID.");
  const { how, reason } = bodyOf(EndBody, req.body);
  res.json(await endRun(req.user, id.data, { how, reason: how === "arrived" ? null : reason! }));
}));

const SwitchBody = z.object({ enabled: z.boolean(says("Choose on or off.")), reason: Reason.nullish() })
  .refine(({ enabled, reason }) => enabled || reason != null, "Choose one of the listed reasons.");
router.put("/admin/fixed-loop/enabled", ...admin, safe(async (req, res) => {
  const { enabled, reason } = bodyOf(SwitchBody, req.body);
  res.json(await switchEjeep(req.user.id, { enabled, reason: enabled ? null : reason! }));
}));

export default router;
