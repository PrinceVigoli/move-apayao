import { Router, type IRouter } from "express";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { requireAdminScope, type ScopedRequest } from "../lib/admin-scope";
import { appFromRequest } from "../lib/app-variant";
import { isIsoDate } from "../lib/iso-date";
import { manilaDate } from "../lib/manila-time";
import { SHIFT_CHECK_GROUPS, SHIFT_CHECK_ITEMS, ShiftCheckBody, evaluateCheck } from "../lib/shift-check";
import { adminShiftChecksForDay, recordShiftCheck, shiftCheckView, todaysCheck } from "../lib/shift-check-db";
import { auditMunicipalView } from "./drivers";

/**
 * Part 15 pre-shift self-check. The driver endpoints serve both driver apps
 * (no variant guard). Going online with a new app needs today's pass; that
 * rule lives in goOnline (lib/driver-availability.ts).
 */
const router: IRouter = Router();

const checklist = { items: SHIFT_CHECK_ITEMS, groups: SHIFT_CHECK_GROUPS };

/** GET /api/drivers/me/shift-check — the checklist and today's (Manila) result. */
router.get("/drivers/me/shift-check", requireAuth, requireRole("driver"), async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;
  const today = await todaysCheck(authReq.user.id);
  res.setHeader("Cache-Control", "no-store");
  res.json({
    ...checklist,
    today: today
      ? { passed: today.passed, checkedAt: today.checkedAt.toISOString(), failedItems: today.failedItems }
      : null,
  });
});

/**
 * POST /api/drivers/me/shift-check — `{ answers, note?, clientRequestId }`.
 * Every attempt is stored (201). The same clientRequestId again returns the
 * stored attempt with 200 and `idempotentReplay: true` (C18).
 */
router.post("/drivers/me/shift-check", requireAuth, requireRole("driver"), async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;
  const parsed = ShiftCheckBody.safeParse(req.body);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    res.status(400).json({
      error:
        field === "note"
          ? "The note can be at most 300 characters."
          : "Send the check with its request ID. Update the app and try again.",
    });
    return;
  }
  const evaluation = evaluateCheck(parsed.data.answers);
  if (!evaluation.ok) {
    res.status(400).json({
      error: evaluation.error,
      missingItems: evaluation.missingItems,
      unknownItems: evaluation.unknownItems,
    });
    return;
  }
  const answers = Object.fromEntries(
    SHIFT_CHECK_ITEMS.map((item) => [item.id, (parsed.data.answers as Record<string, boolean>)[item.id]!]),
  );
  const result = await recordShiftCheck(authReq.user.id, {
    answers,
    passed: evaluation.passed,
    failedItems: evaluation.failedItems,
    note: parsed.data.note,
    app: appFromRequest(req),
    clientRequestId: parsed.data.clientRequestId,
  });
  if (result.kind === "replay") {
    res.status(200).json({ check: shiftCheckView(result.check), idempotentReplay: true });
    return;
  }
  res.status(201).json({ check: shiftCheckView(result.check) });
});

/**
 * GET /api/admin/shift-checks?date=YYYY-MM-DD — one Manila day (default
 * today) for the dashboard. Part 14 scope: a municipal admin sees only their
 * own town's drivers, and the view is audited.
 */
router.get("/admin/shift-checks", requireAuth, requireAdminScope(), async (req, res): Promise<void> => {
  const scopedReq = req as ScopedRequest;
  const raw = req.query.date;
  const date = raw === undefined || raw === "" ? manilaDate() : raw;
  if (typeof date !== "string" || !isIsoDate(date)) {
    res.status(400).json({ error: "date must be a date written as YYYY-MM-DD" });
    return;
  }
  const drivers = await adminShiftChecksForDay(date, scopedReq.adminScope);
  await auditMunicipalView(scopedReq, { kind: "list", list: "shift_checks" });
  res.json({ date, ...checklist, drivers });
});

export default router;
