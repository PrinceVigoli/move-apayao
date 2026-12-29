import { Request, Response, NextFunction } from "express";
import { db } from "@workspace/db";
import { usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { verifyAccessToken, type AccessTokenClaims } from "../lib/tokens";

export interface AuthenticatedRequest extends Request {
  user: {
    id: string;
    email: string;
    role: string;
    fullName: string | null;
    /** Part 14: the town of a municipal_admin; null for every other role. */
    municipality: string | null;
    /**
     * Part 13: `users.can_view_wellness`, read fresh on every request, so a
     * revoked grant takes effect at once. Only meaningful for an admin
     * (lib/wellness.ts hasWellnessAccess).
     */
    canViewWellness?: boolean;
  };
}

/**
 * Provincial (whole-province) admin roles. `municipal_admin` is deliberately
 * not one: it reaches only requireAdminScope() routes (lib/admin-scope.ts).
 */
export function hasProvincialAdminAccess(role: string): boolean {
  return role === "admin" || role === "superadmin";
}

export function canAccessAnyRole(actualRole: string | undefined, allowedRoles: string[]): boolean {
  return (
    actualRole != null &&
    (allowedRoles.includes(actualRole) ||
      (hasProvincialAdminAccess(actualRole) && allowedRoles.includes("admin")))
  );
}

type Resolved = { user: AuthenticatedRequest["user"] } | { error: string };

/** The signed-in user of the request, or why there is none. The role is read from the database, never the token. */
async function resolveUser(req: Request): Promise<Resolved> {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) return { error: "Missing or invalid Authorization header" };
  let claims: AccessTokenClaims;
  try {
    claims = await verifyAccessToken(authHeader.slice(7));
  } catch {
    return { error: "Unauthorized" };
  }
  // Outside of the try: a database that does not answer is a 500 and no 401.
  // After a 401 a driver's phone gives up the SOS that it was sending.
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, claims.sub));
  if (!user || !user.isActive) return { error: "User not found or inactive" };
  return {
    user: {
      id: user.id,
      email: user.email,
      role: user.role,
      fullName: user.fullName,
      municipality: user.municipality,
      canViewWellness: user.canViewWellness,
    },
  };
}

/**
 * The signed-in user, or null for no token or a bad one; never answers. For
 * public endpoints that give an admin more (e.g. GET /loops/:id?includeRoute).
 */
export async function readOptionalUser(req: Request): Promise<AuthenticatedRequest["user"] | null> {
  const resolved = await resolveUser(req).catch(() => null);
  return resolved && "user" in resolved ? resolved.user : null;
}

/**
 * Requires a valid access token issued by this API (see lib/tokens.ts).
 *
 * The role is re-read from the database rather than trusted from the token.
 * An access token lives 15 minutes, so a role change or a deactivated account
 * would otherwise stay in force until it expired — not acceptable for
 * "admin" or for banning a driver mid-shift.
 */
export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const resolved = await resolveUser(req);
  if ("error" in resolved) {
    res.status(401).json({ error: resolved.error });
    return;
  }
  (req as AuthenticatedRequest).user = resolved.user;
  next();
}

/**
 * Requires a specific role (or one of several). Use after requireAuth.
 */
export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const authReq = req as AuthenticatedRequest;
    const actualRole = authReq.user?.role;
    // superadmin inherits provincial-admin permissions. The developer role is
    // intentionally NOT inherited: it can access only endpoints that name it
    // explicitly, chiefly the isolated GIS gateway.
    const allowed = canAccessAnyRole(actualRole, roles);
    if (!allowed) {
      res.status(403).json({ error: "Forbidden: insufficient permissions" });
      return;
    }
    next();
  };
}
