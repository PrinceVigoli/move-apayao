import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { requireDriverApp } from "../lib/app-variant";
import {
  sensitiveActionLimiter,
  wellnessIngestLimiter,
  wellnessLinkLimiter,
  wellnessPairingCreateLimiter,
  wellnessPairingPollLimiter,
} from "../lib/rate-limit";
import {
  PAIRING_CODE_INVALID,
  WELLNESS_ACCESS_REQUIRED,
  WELLNESS_CONSENT_OUTDATED,
  WELLNESS_CONSENT_REQUIRED,
  WELLNESS_CONSENT_VERSION,
  WELLNESS_DISABLED,
  WELLNESS_EJEEP_ONLY,
  WellnessSummaryBody,
  hasWellnessAccess,
  isPairingCodeFormat,
  isPollSecretFormat,
  normalisePairingCode,
  readWellnessDeviceAuthorization,
} from "../lib/wellness";
import {
  adminWellnessDrivers,
  adminWellnessHistory,
  auditWellnessRead,
  createPairing,
  driverServiceClass,
  driverWellnessView,
  hasWellnessLeftover,
  ingestSummary,
  isWellnessEnabled,
  linkPairing,
  pollPairing,
  readWellnessSetting,
  recordConsent,
  setWellnessAccess,
  setWellnessEnabled,
  withdrawConsent,
} from "../lib/wellness-db";

/**
 * Part 13: opt-in driver wellness monitoring (e-jeep drivers, Garmin watch),
 * OFF by default. Monitoring only: no alert, prompt, block or verdict.
 *
 * - Driver (E-Jeep Driver app): status, consent, withdraw, link the watch.
 *   Withdraw and the yes/no leftover check also work from the Trike app.
 * - Watch (MOVE Wellness, no account): pairing create/poll, summary ingest
 *   with `Authorization: Device <token>`.
 * - Admin: wellness access is a separate per-account grant
 *   (`users.can_view_wellness`); superadmins always have it; municipal
 *   admins never (requireRole("admin") refuses them). Every read is audited.
 * - Superadmin: the on/off switch and the per-account grant.
 *
 * Everything is `Cache-Control: no-store` (health data, secrets).
 */
const router: IRouter = Router();

const noStore = (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cache-Control", "no-store");
  next();
};
router.use(["/drivers/me/wellness", "/wellness", "/admin/wellness", "/admin/settings/wellness", "/admin/users/:id/wellness-access"], noStore);

const EJEEP_ONLY_BODY = { error: "Driver wellness is for e-jeep drivers only.", code: WELLNESS_EJEEP_ONLY };
const DISABLED_BODY = { error: "Driver wellness monitoring is turned off.", code: WELLNESS_DISABLED };

/** Admin reads: a superadmin, or an admin granted wellness access. Mount after requireRole("admin"). */
export function requireWellnessAccess(req: Request, res: Response, next: NextFunction): void {
  const user = (req as AuthenticatedRequest).user;
  if (user && hasWellnessAccess(user)) {
    next();
    return;
  }
  res.status(403).json({ error: "Wellness access is required.", code: WELLNESS_ACCESS_REQUIRED });
}

const driverId = (req: Request) => (req as AuthenticatedRequest).user.id;

async function isEjeepDriver(id: string): Promise<boolean> {
  return (await driverServiceClass(id)) === "ejeep";
}

// ---- driver (E-Jeep Driver app) ---------------------------------------------------

/** GET /api/drivers/me/wellness — the driver's own status and last 24 h. */
router.get(
  "/drivers/me/wellness",
  requireAuth,
  requireRole("driver"),
  requireDriverApp("ejeep-driver"),
  async (req, res): Promise<void> => {
    if (!(await isEjeepDriver(driverId(req)))) {
      res.status(403).json(EJEEP_ONLY_BODY);
      return;
    }
    res.json(await driverWellnessView(driverId(req)));
  },
);

/**
 * GET /api/drivers/me/wellness/leftover — `{ hasData }`: whether the driver
 * still has wellness data to delete (consent, watch, pending code or
 * summaries). Yes/no only, no figures. Any class, switch on or off, and from
 * either driver app (no requireDriverApp), so the Trike app can offer the
 * delete above to a driver moved from e-jeep (review M3).
 */
router.get(
  "/drivers/me/wellness/leftover",
  requireAuth,
  requireRole("driver"),
  async (req, res): Promise<void> => {
    res.json({ hasData: await hasWellnessLeftover(driverId(req)) });
  },
);

const ConsentBody = z.object({ consentVersion: z.string() }).strict();

/** POST /api/drivers/me/wellness/consent — `{ consentVersion }`, which must be the current version. */
router.post(
  "/drivers/me/wellness/consent",
  requireAuth,
  requireRole("driver"),
  requireDriverApp("ejeep-driver"),
  async (req, res): Promise<void> => {
    const parsed = ConsentBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Send the consent version you agreed to." });
      return;
    }
    if (!(await isEjeepDriver(driverId(req)))) {
      res.status(403).json(EJEEP_ONLY_BODY);
      return;
    }
    if (!(await isWellnessEnabled())) {
      res.status(409).json(DISABLED_BODY);
      return;
    }
    if (parsed.data.consentVersion !== WELLNESS_CONSENT_VERSION) {
      res.status(409).json({
        error: "The wellness consent note has changed. Read it again before turning sharing on.",
        code: WELLNESS_CONSENT_OUTDATED,
        consentVersion: WELLNESS_CONSENT_VERSION,
      });
      return;
    }
    await recordConsent(driverId(req));
    res.json(await driverWellnessView(driverId(req)));
  },
);

/**
 * DELETE /api/drivers/me/wellness — withdraw consent: stops ingest at once,
 * revokes the watch and deletes every summary. Always allowed for the
 * driver's own data (even if the switch is off or their class changed), and
 * from either driver app: no requireDriverApp, so a driver moved to trike can
 * still opt out from the Trike app (review M3).
 */
router.delete(
  "/drivers/me/wellness",
  requireAuth,
  requireRole("driver"),
  async (req, res): Promise<void> => {
    await withdrawConsent(driverId(req));
    res.json(await driverWellnessView(driverId(req)));
  },
);

const LinkBody = z.object({ code: z.string().max(32) }).strict();

/** POST /api/drivers/me/wellness/link — `{ code }` shown on the watch. Needs current consent. */
router.post(
  "/drivers/me/wellness/link",
  requireAuth,
  requireRole("driver"),
  requireDriverApp("ejeep-driver"),
  wellnessLinkLimiter,
  async (req, res): Promise<void> => {
    const parsed = LinkBody.safeParse(req.body ?? {});
    const code = parsed.success ? normalisePairingCode(parsed.data.code) : "";
    if (!isPairingCodeFormat(code)) {
      res.status(400).json({ error: "Type the 6-character code shown on your watch.", code: PAIRING_CODE_INVALID });
      return;
    }
    if (!(await isEjeepDriver(driverId(req)))) {
      res.status(403).json(EJEEP_ONLY_BODY);
      return;
    }
    if (!(await isWellnessEnabled())) {
      res.status(409).json(DISABLED_BODY);
      return;
    }
    const result = await linkPairing(driverId(req), code);
    if (result.kind === "consent_required") {
      res.status(409).json({ error: "Turn on wellness sharing first.", code: WELLNESS_CONSENT_REQUIRED });
      return;
    }
    if (result.kind === "invalid") {
      res.status(404).json({
        error: "That code didn't work. Check the code on your watch, or open MOVE Wellness again for a new one.",
        code: PAIRING_CODE_INVALID,
      });
      return;
    }
    res.json(await driverWellnessView(driverId(req)));
  },
);

// ---- watch (MOVE Wellness Connect IQ app; no account) ------------------------------

/**
 * POST /api/wellness/pairings — a new pairing code for the watch to show.
 * 409 WELLNESS_DISABLED while the switch is off (not a 5xx: an idle watch
 * retrying must not fill the error log).
 */
router.post("/wellness/pairings", wellnessPairingCreateLimiter, async (_req, res): Promise<void> => {
  if (!(await isWellnessEnabled())) {
    res.status(409).json(DISABLED_BODY);
    return;
  }
  res.status(201).json(await createPairing());
});

const PairingId = z.string().uuid();

/**
 * GET /api/wellness/pairings/:id with header `x-poll-secret`. 200 with
 * `status` pending | linked (with the one-time `deviceToken`) | expired |
 * linked_elsewhere_or_used; 404 for an unknown id or a wrong secret.
 */
router.get("/wellness/pairings/:id", wellnessPairingPollLimiter, async (req, res): Promise<void> => {
  const id = PairingId.safeParse(req.params.id);
  const secret = req.headers["x-poll-secret"];
  if (!id.success || !isPollSecretFormat(secret)) {
    res.status(404).json({ error: "Pairing not found." });
    return;
  }
  const result = await pollPairing(id.data, secret);
  switch (result.kind) {
    case "not_found":
      res.status(404).json({ error: "Pairing not found." });
      return;
    case "pending":
      res.json({ status: "pending", expiresAt: result.expiresAt });
      return;
    case "expired":
      res.json({ status: "expired" });
      return;
    case "used":
      res.json({ status: "linked_elsewhere_or_used" });
      return;
    case "token":
      res.json({ status: "linked", deviceToken: result.deviceToken });
      return;
  }
});

/**
 * POST /api/wellness/summaries with `Authorization: Device <token>`.
 * 201 `{ stored: true }`; 202 `{ stored: false, reason }`; 401 bad token; 400 bad body.
 */
router.post("/wellness/summaries", wellnessIngestLimiter, async (req, res): Promise<void> => {
  const token = readWellnessDeviceAuthorization(req.headers.authorization);
  if (!token) {
    res.status(401).json({ error: "Watch not linked." });
    return;
  }
  const parsed = WellnessSummaryBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid summary." });
    return;
  }
  const result = await ingestSummary(token, parsed.data);
  if (result.kind === "unauthorized") {
    res.status(401).json({ error: "Watch not linked." });
    return;
  }
  if (result.kind === "stored") {
    res.status(201).json({ stored: true });
    return;
  }
  res.status(202).json({ stored: false, reason: result.reason });
});

// ---- admin ---------------------------------------------------------------------------

/** GET /api/admin/settings/wellness — the switch (wellness access or superadmin). */
router.get(
  "/admin/settings/wellness",
  requireAuth,
  requireRole("admin"),
  requireWellnessAccess,
  async (_req, res): Promise<void> => {
    res.json(await readWellnessSetting());
  },
);

const SettingBody = z.object({ enabled: z.boolean() }).strict();

/** PUT /api/admin/settings/wellness — `{ enabled }`, superadmin only, audited `settings.wellness_toggled`. */
router.put(
  "/admin/settings/wellness",
  requireAuth,
  requireRole("superadmin"),
  sensitiveActionLimiter,
  async (req, res): Promise<void> => {
    const parsed = SettingBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Send { enabled: true | false }." });
      return;
    }
    res.json(await setWellnessEnabled((req as AuthenticatedRequest).user.id, parsed.data.enabled));
  },
);

const AccessBody = z.object({ canViewWellness: z.boolean() }).strict();

/**
 * PATCH /api/admin/users/:id/wellness-access — `{ canViewWellness }`, superadmin only.
 * Granting needs an admin/superadmin target; removal works on any account.
 */
router.patch(
  "/admin/users/:id/wellness-access",
  requireAuth,
  requireRole("superadmin"),
  sensitiveActionLimiter,
  async (req, res): Promise<void> => {
    const id = z.string().uuid().safeParse(req.params.id);
    const body = AccessBody.safeParse(req.body ?? {});
    if (!id.success || !body.success) {
      res.status(400).json({ error: "Send { canViewWellness: true | false } for a valid user." });
      return;
    }
    const result = await setWellnessAccess((req as AuthenticatedRequest).user.id, id.data, body.data.canViewWellness);
    if (result.kind === "not_found") {
      res.status(404).json({ error: "User not found." });
      return;
    }
    if (result.kind === "not_admin") {
      res.status(409).json({ error: "Wellness access can only be given to admin and superadmin accounts.", code: "WELLNESS_ACCESS_ADMINS_ONLY" });
      return;
    }
    res.json({ user: result.user });
  },
);

/** GET /api/admin/wellness/drivers — consented e-jeep drivers online now. Audited `wellness.viewed_list`. */
router.get(
  "/admin/wellness/drivers",
  requireAuth,
  requireRole("admin"),
  requireWellnessAccess,
  async (req, res): Promise<void> => {
    if (!(await isWellnessEnabled())) {
      res.json({ enabled: false, generatedAt: new Date().toISOString(), staleAfterMinutes: 15, drivers: [] });
      return;
    }
    const list = await adminWellnessDrivers();
    await auditWellnessRead((req as AuthenticatedRequest).user.id, { kind: "list", driverIds: list.drivers.map((d) => d.driverId) });
    res.json({ enabled: true, staleAfterMinutes: 15, ...list });
  },
);

/** GET /api/admin/wellness/drivers/:id/history — the last 24 h. Audited `wellness.viewed_driver`. */
router.get(
  "/admin/wellness/drivers/:id/history",
  requireAuth,
  requireRole("admin"),
  requireWellnessAccess,
  async (req, res): Promise<void> => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: "Invalid driver ID" });
      return;
    }
    if (!(await isWellnessEnabled())) {
      res.json({ enabled: false, driver: null, summaries: [] });
      return;
    }
    const history = await adminWellnessHistory(id.data);
    if (!history) {
      res.status(404).json({ error: "No wellness data for this driver." });
      return;
    }
    await auditWellnessRead((req as AuthenticatedRequest).user.id, { kind: "driver", driverId: id.data });
    res.json({ enabled: true, ...history });
  },
);

export default router;
