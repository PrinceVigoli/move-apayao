import type { NextFunction, Request, Response } from "express";
import { eq, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { APAYAO_MUNICIPALITIES, type Municipality } from "@workspace/db";
import { hasProvincialAdminAccess, type AuthenticatedRequest } from "../middlewares/auth";

/**
 * Part 14 admin scope. Province: admin and superadmin. Municipality: a
 * municipal_admin, bound to one town of Apayao.
 *
 * A municipal admin is NOT a provincial admin: hasProvincialAdminAccess and
 * requireRole("admin") keep refusing it. Its powers (view drivers, approve,
 * reports) are opted into per route with requireAdminScope().
 */
export type AdminScope = { kind: "province" } | { kind: "municipality"; municipality: string };

export type ScopedRequest = AuthenticatedRequest & { adminScope: AdminScope };

export function isMunicipality(value: unknown): value is Municipality {
  return typeof value === "string" && (APAYAO_MUNICIPALITIES as readonly string[]).includes(value);
}

/** The admin scope of a user, or null (fail closed) for anyone else. */
export function scopeFor(user: { role: string; municipality?: string | null }): AdminScope | null {
  if (hasProvincialAdminAccess(user.role)) return { kind: "province" };
  if (user.role === "municipal_admin" && isMunicipality(user.municipality)) {
    return { kind: "municipality", municipality: user.municipality };
  }
  return null;
}

/**
 * Whether `scope` may see or act on a driver whose profile municipality is
 * `driverMunicipality`. A municipal admin never acts on a driver with no
 * municipality or another town's. For a write, call it inside the
 * transaction, on the row read FOR UPDATE (rule 21, A13).
 */
export function canActOnDriver(scope: AdminScope | null, driverMunicipality: string | null | undefined): boolean {
  if (!scope) return false;
  if (scope.kind === "province") return true;
  return driverMunicipality != null && driverMunicipality === scope.municipality;
}

/**
 * SQL filter on a driver-municipality column for `scope`: undefined (no
 * filter) for the province, equality for a town, and `false` for no scope.
 */
export function driverScopeCondition(scope: AdminScope | null, column: AnyPgColumn): SQL | undefined {
  if (!scope) return sql`false`;
  if (scope.kind === "province") return undefined;
  return eq(column, scope.municipality);
}

/**
 * SQL filter on a column holding a driver's user id (e.g. `trips.driver_id`):
 * undefined (no filter) for the province, `false` for no scope, and for a
 * town "this id is a driver profile registered in the town". A null id is
 * never in a town's scope (`null in (...)` is not true), so rows with no
 * driver are left out of a municipal view. Task 35 (scoped reports).
 *
 * The subquery uses its own alias, so it is safe in a query that already
 * reads `driver_profiles`.
 */
export function driverIdScopeCondition(scope: AdminScope | null, driverId: SQLWrapper): SQL | undefined {
  if (!scope) return sql`false`;
  if (scope.kind === "province") return undefined;
  return sql`${driverId} in (select scope_dp.user_id from driver_profiles scope_dp where scope_dp.municipality = ${scope.municipality})`;
}

/**
 * SQL filter on a column holding a fleet vehicle id: for a town, the vehicle
 * was assigned (vehicle_driver_assignments) to a driver registered in the
 * town at some time in `[from, to]`; a null `to` means "still open". The
 * province gets no filter, no scope gets `false`. Task 35 (tracker alerts and
 * the vehicle list in scoped reports).
 */
export function vehicleScopeCondition(
  scope: AdminScope | null,
  vehicleId: SQLWrapper,
  during: { from: SQLWrapper | Date; to: SQLWrapper | Date },
): SQL | undefined {
  if (!scope) return sql`false`;
  if (scope.kind === "province") return undefined;
  return sql`exists (select 1 from vehicle_driver_assignments scope_vda join driver_profiles scope_dp on scope_dp.user_id = scope_vda.driver_id where scope_vda.vehicle_id = ${vehicleId} and scope_dp.municipality = ${scope.municipality} and scope_vda.assigned_at < coalesce(${during.to}, 'infinity'::timestamptz) and (scope_vda.unassigned_at is null or scope_vda.unassigned_at >= ${during.from}))`;
}

/** The scope as written to audit metadata (`metadata.scope`). */
export function scopeForAudit(scope: AdminScope): string {
  return scope.kind === "province" ? "province" : `municipality:${scope.municipality}`;
}

/**
 * A12: a driver sets their municipality once. `current` is the value read
 * after the set-once UPDATE matched no row.
 *  - set: still null (only on the first, matching write)
 *  - unchanged: already this value, an idempotent retry (200)
 *  - conflict: already another value (409, ask the office)
 */
export function municipalitySetOutcome(current: string | null, requested: string): "set" | "unchanged" | "conflict" {
  if (current == null) return "set";
  return current === requested ? "unchanged" : "conflict";
}

/**
 * Route guard for Part 14 municipal routes. Allows admin, superadmin and a
 * municipal_admin with a valid municipality, and sets `req.adminScope`.
 * Mount after requireAuth. Every route that uses it must filter or check
 * its rows with the scope (404 when out of scope).
 */
export function requireAdminScope() {
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = (req as AuthenticatedRequest).user;
    const scope = user ? scopeFor(user) : null;
    if (!scope) {
      res.status(403).json({ error: "Forbidden: insufficient permissions" });
      return;
    }
    (req as ScopedRequest).adminScope = scope;
    next();
  };
}
