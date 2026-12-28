import { Router, type IRouter, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { requireAdminScope, type ScopedRequest } from "../lib/admin-scope";
import { adminSiteUrl } from "../lib/admin-site";
import { appFromRequest } from "../lib/app-variant";
import { parseIdParam } from "../lib/http";
import { isMailConfigured, mailErrorCode, sendOfficeEmail } from "../lib/mailer";
import { sensitiveActionLimiter, sosLocationLimiter } from "../lib/rate-limit";
import {
  CancelSosBody,
  RaiseSosBody,
  SOS_ALREADY_ACKNOWLEDGED,
  SOS_CLOSED,
  SOS_DRIVER_PROFILE_REQUIRED,
  SOS_EMAIL_FAILED,
  SOS_EMAIL_NOT_SET_UP,
  SOS_NOT_FOUND,
  SosLocationBody,
} from "../lib/sos";
import { sosTestEmail, type OfficeEmail } from "../lib/sos-email";
import {
  activeDriverSos,
  adminActiveSos,
  adminSosAction,
  adminSosById,
  adminSosTrail,
  cancelSos,
  driverSosView,
  notifyStaffOfSos,
  raiseSos,
  recordSosLocation,
  type SosRow,
} from "../lib/sos-db";
import { auditMunicipalView } from "./drivers";

/**
 * Part 17 driver SOS.
 *
 * Driver endpoints (both apps): requireAuth, the role driver or
 * driver_applicant, and a driver profile (C16). Deliberately no
 * requireDriverApp, shift-check, consent, municipality or location gate:
 * an SOS always works for a signed-in driver. Nothing here changes a trip,
 * run or walk-up (rule 13).
 *
 * Admin endpoints: requireAdminScope() (Part 14). A municipal admin sees,
 * and may acknowledge, only SOS of their own town's drivers; resolving stays
 * with the provincial office through PATCH /incidents/:id.
 */
const router: IRouter = Router();

const noStore = (res: Response) => res.setHeader("Cache-Control", "no-store");
const DRIVER_ROLES = ["driver", "driver_applicant"] as const;

function closedBody(sos: SosRow) {
  return { error: "This SOS is already closed.", code: SOS_CLOSED, sos: driverSosView(sos) };
}
const NOT_FOUND_BODY = { error: "SOS not found.", code: SOS_NOT_FOUND };

/**
 * POST /api/drivers/me/sos — `{ sosRequestId?, lat?, lon?, accuracyM?, capturedAt?, sentAt?, note? }`.
 * 201 a new SOS (staff get a push and an e-mail after commit, at most 3 times
 * per driver per 10 min; the answer waits for neither); 200 an open SOS
 * reused, or a replay of the same sosRequestId (A8). Without a key and with no
 * open SOS it always creates (I1). Not behind the API-wide per-IP limiter (I4).
 */
router.post("/drivers/me/sos", requireAuth, requireRole(...DRIVER_ROLES), async (req, res): Promise<void> => {
  noStore(res);
  const authReq = req as AuthenticatedRequest;
  const parsed = RaiseSosBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid SOS body." });
    return;
  }
  const result = await raiseSos({ id: authReq.user.id, role: authReq.user.role }, parsed.data, { app: appFromRequest(req) });
  if (result.kind === "forbidden") {
    res.status(403).json({ error: "SOS needs a driver account.", code: SOS_DRIVER_PROFILE_REQUIRED });
    return;
  }
  if (result.kind === "inactive") {
    res.status(401).json({ error: "This account is no longer active." });
    return;
  }
  if (result.kind === "created") {
    // After commit, only from the request that inserted it (rule 22); not
    // when the per-driver throttle skipped it (I3, audited).
    if (result.notify) void notifyStaffOfSos(result.sos.id, result.notify);
    req.log.warn(
      { sosId: result.sos.id, tripId: result.sos.tripId, runId: result.sos.fixedLoopRunId, pushed: result.notify != null },
      "Driver SOS raised",
    );
    res.status(201).json({ sos: driverSosView(result.sos), outcome: "created" });
    return;
  }
  res.status(200).json({
    sos: driverSosView(result.sos),
    outcome: result.kind,
    // M2: on a replay of an old key, the driver's current open SOS (if a different one).
    currentOpen: result.currentOpen ? driverSosView(result.currentOpen) : null,
  });
});

/** GET /api/drivers/me/sos/active — the open SOS, or `{ sos: null }` once resolved. */
router.get("/drivers/me/sos/active", requireAuth, requireRole(...DRIVER_ROLES), async (req, res): Promise<void> => {
  noStore(res);
  const authReq = req as AuthenticatedRequest;
  const sos = await activeDriverSos(authReq.user.id);
  res.json({ sos: sos ? driverSosView(sos) : null });
});

/**
 * POST /api/drivers/me/sos/:id/location — `{ lat, lon, accuracyM?, capturedAt, sentAt? }`.
 * Only while open or reviewing (409 SOS_CLOSED otherwise; the app stops). A
 * stale id is applied to the driver's current open SOS (A8), but only for a
 * point captured no earlier than 60 s before that SOS was created; an older
 * one gets 409 SOS_CLOSED for the stale id (I2). A point captured more than
 * 10 min before its SOS was created is ignored (200, stored false).
 * No API-wide per-IP limit (I4); sosLocationLimiter, 120/min per driver.
 */
router.post(
  "/drivers/me/sos/:id/location",
  requireAuth,
  requireRole(...DRIVER_ROLES),
  sosLocationLimiter,
  async (req, res): Promise<void> => {
    noStore(res);
    const authReq = req as AuthenticatedRequest;
    const id = parseIdParam(req.params.id);
    const parsed = SosLocationBody.safeParse(req.body);
    if (id === null || !parsed.success) {
      res.status(400).json({ error: "Send { lat, lon, accuracyM?, capturedAt, sentAt? } for an SOS id." });
      return;
    }
    const result = await recordSosLocation(authReq.user.id, id, parsed.data);
    if (result.kind === "not_found") {
      res.status(404).json(NOT_FOUND_BODY);
      return;
    }
    if (result.kind === "closed") {
      res.status(409).json(closedBody(result.sos));
      return;
    }
    res.json({ sos: driverSosView(result.sos), stored: result.stored ?? false });
  },
);

/**
 * POST /api/drivers/me/sos/:id/cancel — `{ note? }`: "I'm safe". Acts only on
 * the named SOS, never on a newer one (C1). 200, also on a replay
 * (`idempotentReplay` when the driver already cancelled it); 409 SOS_CLOSED
 * when it was closed any other way.
 */
router.post("/drivers/me/sos/:id/cancel", requireAuth, requireRole(...DRIVER_ROLES), async (req, res): Promise<void> => {
  noStore(res);
  const authReq = req as AuthenticatedRequest;
  const id = parseIdParam(req.params.id);
  const parsed = CancelSosBody.safeParse(req.body ?? {});
  if (id === null || !parsed.success) {
    res.status(400).json({ error: "Send { note? } (at most 500 characters) for an SOS id." });
    return;
  }
  const result = await cancelSos(authReq.user.id, id, parsed.data.note);
  if (result.kind === "not_found") {
    res.status(404).json(NOT_FOUND_BODY);
    return;
  }
  if (result.kind === "closed") {
    res.status(409).json(closedBody(result.sos));
    return;
  }
  res.json({ sos: driverSosView(result.sos), ...(result.replay ? { idempotentReplay: true } : {}) });
});

// --- Admin -------------------------------------------------------------------------

/** GET /api/admin/sos/active — open and reviewing SOS in scope, newest first (polled every 10 s). */
router.get("/admin/sos/active", requireAuth, requireAdminScope(), async (req, res): Promise<void> => {
  noStore(res);
  const scopedReq = req as ScopedRequest;
  const items = await adminActiveSos(scopedReq.adminScope);
  await auditMunicipalView(scopedReq, { kind: "list", list: "sos" });
  res.json({ items, serverTime: new Date().toISOString() });
});

/** What the test e-mail does besides HTTP; tests swap it. */
export interface TestEmailDeps {
  configured(): boolean;
  send(to: string, email: OfficeEmail): Promise<void>;
}

/**
 * POST /api/admin/sos/test-email — the SOS e-mail as a test, so that an admin
 * sees whether a real one would arrive. Only to the address of the signed-in
 * account, never to one from the request. 200 once the mail server took it;
 * 503 SOS_EMAIL_NOT_SET_UP without a mail account; 502 SOS_EMAIL_FAILED.
 */
export function sosTestEmailHandler(deps: TestEmailDeps = { configured: isMailConfigured, send: sendOfficeEmail }) {
  return async (req: Request, res: Response): Promise<void> => {
    noStore(res);
    const to = (req as AuthenticatedRequest).user.email;
    if (!deps.configured()) {
      res.status(503).json({ error: "The server can't send e-mails yet.", code: SOS_EMAIL_NOT_SET_UP });
      return;
    }
    try {
      await deps.send(to, sosTestEmail({ sentAt: new Date(), url: adminSiteUrl("/sos") }));
    } catch (err) {
      req.log.warn({ code: mailErrorCode(err) }, "The test of the SOS e-mail was not sent");
      res.status(502).json({ error: "The e-mail could not be sent. Try again in a minute.", code: SOS_EMAIL_FAILED });
      return;
    }
    res.json({ to });
  };
}

router.post("/admin/sos/test-email", requireAuth, requireAdminScope(), sensitiveActionLimiter, sosTestEmailHandler());

/** GET /api/admin/sos/:id — one SOS in any status (the push deep link). 404 when out of scope. */
router.get("/admin/sos/:id", requireAuth, requireAdminScope(), async (req, res): Promise<void> => {
  noStore(res);
  const scopedReq = req as ScopedRequest;
  const id = parseIdParam(req.params.id);
  if (id === null) {
    res.status(400).json({ error: "Invalid SOS id." });
    return;
  }
  const sos = await adminSosById(scopedReq.adminScope, id);
  if (!sos) {
    res.status(404).json(NOT_FOUND_BODY);
    return;
  }
  await auditMunicipalView(scopedReq, { kind: "list", list: "sos" });
  res.json({ sos });
});

/** GET /api/admin/sos/:id/trail — the live trail, oldest first. */
router.get("/admin/sos/:id/trail", requireAuth, requireAdminScope(), async (req, res): Promise<void> => {
  noStore(res);
  const scopedReq = req as ScopedRequest;
  const id = parseIdParam(req.params.id);
  if (id === null) {
    res.status(400).json({ error: "Invalid SOS id." });
    return;
  }
  const trail = await adminSosTrail(scopedReq.adminScope, id);
  if (!trail) {
    res.status(404).json(NOT_FOUND_BODY);
    return;
  }
  await auditMunicipalView(scopedReq, { kind: "list", list: "sos" });
  res.json(trail);
});

/**
 * POST /api/admin/sos/:id/acknowledge — open -> reviewing, audited
 * `sos.acknowledged`. 200 again for the same admin; 409
 * SOS_ALREADY_ACKNOWLEDGED (another admin) or SOS_CLOSED (resolved).
 */
router.post("/admin/sos/:id/acknowledge", requireAuth, requireAdminScope(), async (req, res): Promise<void> => {
  noStore(res);
  const scopedReq = req as ScopedRequest;
  const id = parseIdParam(req.params.id);
  if (id === null) {
    res.status(400).json({ error: "Invalid SOS id." });
    return;
  }
  const result = await db.transaction((trx) =>
    adminSosAction(trx, { scope: scopedReq.adminScope, actorId: scopedReq.user.id, id, action: "acknowledge", via: "sos" }),
  );
  if (result.kind === "not_found") {
    res.status(404).json(NOT_FOUND_BODY);
    return;
  }
  const sos = await adminSosById(scopedReq.adminScope, id);
  if (result.kind === "closed") {
    res.status(409).json({ error: "This SOS is already closed.", code: SOS_CLOSED, sos });
    return;
  }
  if (result.kind === "conflict") {
    res.status(409).json({ error: "Another admin has already taken this SOS.", code: SOS_ALREADY_ACKNOWLEDGED, sos });
    return;
  }
  res.json({ sos, ...(result.replay ? { idempotentReplay: true } : {}) });
});

export default router;
