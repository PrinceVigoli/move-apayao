import { hasProvincialAdminAccess } from "../middlewares/auth";
import { scopeFor, type AdminScope } from "./admin-scope";

/**
 * Who may read which incident reports (GET /incidents and GET /incidents/:id).
 *
 * - all: a provincial admin or superadmin, every report.
 * - town_sos: a municipal admin (owner ruling 2026-12-17, "Yes, own town"),
 *   only SOS alerts whose driver is registered in their town, by the same
 *   rule as the SOS routes (`driverScopeCondition` on the driver profile's
 *   municipality). They do NOT keep "own reports": the rule is SOS in town
 *   only, so a report they raised themselves is never a reason to widen
 *   their view. Resolving stays provincial (PATCH /incidents/:id).
 * - none: a municipal admin without a valid town. Fail closed: nothing.
 * - own: everyone else, only their own reports.
 *
 * The town comes from the account (`scopeFor`), never from the request.
 */
export type IncidentVisibility =
  | { kind: "all" }
  | { kind: "own" }
  | { kind: "town_sos"; scope: AdminScope & { kind: "municipality" } }
  | { kind: "none" };

export function incidentVisibilityFor(user: { role: string; municipality?: string | null }): IncidentVisibility {
  if (hasProvincialAdminAccess(user.role)) return { kind: "all" };
  if (user.role === "municipal_admin") {
    const scope = scopeFor(user);
    return scope && scope.kind === "municipality" ? { kind: "town_sos", scope } : { kind: "none" };
  }
  return { kind: "own" };
}

/** What the office wrote when it closed an SOS is for the office. The person who reported it never gets it. */
export function withoutOfficeNotes<T extends { closingResult: unknown; closingNote: unknown }>(report: T): T {
  return { ...report, closingResult: null, closingNote: null };
}

/** A town view holds only SOS: any other `type` filter matches nothing (never another type). */
export function townSosTypeMatches(type: string | undefined): boolean {
  return type === undefined || type === "sos";
}
