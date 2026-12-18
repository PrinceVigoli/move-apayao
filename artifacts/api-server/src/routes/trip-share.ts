import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { parseIdParam } from "../lib/http";
import { publicTripShareIpLimiter, publicTripShareLimiter, tripShareCreateLimiter } from "../lib/rate-limit";
import { SHARE_ENDED_BODY, SHARE_UNAVAILABLE_BODY, parsePublicSiteOrigin } from "../lib/trip-share";
import { createShareLink, getShareStatus, readPublicShare, revokeShareLink, type ShareFailure } from "../lib/trip-share-db";

/**
 * Part 21: passenger trip share links (trike trips). The passenger makes a
 * link; anyone holding it follows the ride on the website's /t/<token> page
 * through GET /public/trip-share/:token, with no account. Responses are never
 * cached. CORS for the public read is set in app.ts (PUBLIC_SITE_ORIGIN only).
 */
const router: IRouter = Router();

const noStore = (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cache-Control", "no-store");
  next();
};

/** The public read: never cached, never indexed, on every answer (200, 404 and 429). */
export const publicShareHeaders = (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  next();
};

function tripIdOf(req: Request, res: Response): number | null {
  const tripId = parseIdParam(req.params.id);
  if (tripId === null) res.status(400).json({ error: "Invalid trip ID" });
  return tripId;
}

const fail = (res: Response, failure: ShareFailure) => res.status(failure.status).json(failure.body);

/** The deleted-account insert guard (0004) raises 23514 for an account deleted mid-request. */
function isDeletedAccountGuard(error: unknown): boolean {
  const value = error as { code?: string; cause?: { code?: string; message?: string }; message?: string };
  const code = value?.code ?? value?.cause?.code;
  const message = value?.message ?? value?.cause?.message ?? "";
  return code === "23514" && message.includes("deleted account");
}

/**
 * POST /api/trips/:id/share
 * 201 { url, expiresAt }. A new call revokes the previous link (one live link
 * per trip). 409 TRIP_NOT_SHAREABLE unless accepted, arrived or in_progress.
 */
router.post(
  "/trips/:id/share",
  noStore,
  requireAuth,
  requireRole("passenger"),
  tripShareCreateLimiter,
  async (req, res): Promise<void> => {
    const tripId = tripIdOf(req, res);
    if (tripId === null) return;
    const origin = parsePublicSiteOrigin(process.env.PUBLIC_SITE_ORIGIN);
    if (!origin) {
      req.log?.warn("PUBLIC_SITE_ORIGIN is not set or invalid; trip sharing is unavailable");
      res.status(503).json(SHARE_UNAVAILABLE_BODY);
      return;
    }
    let result;
    try {
      result = await createShareLink(tripId, (req as AuthenticatedRequest).user.id, origin);
    } catch (error) {
      if (isDeletedAccountGuard(error)) {
        res.status(403).json({ error: "This account is no longer active" });
        return;
      }
      throw error;
    }
    if (!result.ok) {
      fail(res, result);
      return;
    }
    res.status(201).json({ url: result.url, expiresAt: result.expiresAt });
  },
);

/** GET /api/trips/:id/share: { active, expiresAt } for the trip's passenger. */
router.get("/trips/:id/share", noStore, requireAuth, requireRole("passenger"), async (req, res): Promise<void> => {
  const tripId = tripIdOf(req, res);
  if (tripId === null) return;
  const result = await getShareStatus(tripId, (req as AuthenticatedRequest).user.id);
  if (!result.ok) {
    fail(res, result);
    return;
  }
  res.json(result.status);
});

/** DELETE /api/trips/:id/share: stop sharing. Idempotent; 200 { active: false, expiresAt: null }. */
router.delete("/trips/:id/share", noStore, requireAuth, requireRole("passenger"), async (req, res): Promise<void> => {
  const tripId = tripIdOf(req, res);
  if (tripId === null) return;
  const result = await revokeShareLink(tripId, (req as AuthenticatedRequest).user.id);
  if (!result.ok) {
    fail(res, result);
    return;
  }
  res.json(result.status);
});

/**
 * GET /api/public/trip-share/:token (no auth). The same 404 body for a
 * malformed, unknown, revoked or expired token, so nothing can be told apart.
 */
router.get(
  "/public/trip-share/:token",
  // Headers first, so a 429 from the limiters is never cached or indexed (review M2).
  publicShareHeaders,
  publicTripShareIpLimiter,
  publicTripShareLimiter,
  async (req, res): Promise<void> => {
    const view = await readPublicShare(req.params.token);
    if (!view) {
      res.status(404).json(SHARE_ENDED_BODY);
      return;
    }
    res.json(view);
  },
);

export default router;
