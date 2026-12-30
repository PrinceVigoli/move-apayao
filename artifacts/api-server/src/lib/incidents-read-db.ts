import { and, desc, eq, getTableColumns, type SQL } from "drizzle-orm";
import { db, driverProfilesTable, incidentReportsTable, type IncidentReport } from "@workspace/db";
import { driverScopeCondition, type AdminScope } from "./admin-scope";

/**
 * Municipal view of the incident list (owner ruling 2026-12-17): SOS rows
 * whose driver is registered in the admin's town. The town rule is the SOS
 * routes' own (`driverScopeCondition` on `driver_profiles.municipality`, the
 * same filter lib/sos-db.ts uses), so a driver with no town, another town's
 * driver, a deleted profile and every non-SOS type are all left out.
 */
function townSosQuery(scope: AdminScope, extra?: SQL) {
  return db
    .select(getTableColumns(incidentReportsTable))
    .from(incidentReportsTable)
    .leftJoin(driverProfilesTable, eq(driverProfilesTable.userId, incidentReportsTable.reporterId))
    .where(and(eq(incidentReportsTable.type, "sos"), driverScopeCondition(scope, driverProfilesTable.municipality), extra));
}

/** GET /incidents for a municipal admin, newest first; with a `status` only those. */
export async function listTownSos(scope: AdminScope, status: string | undefined, limit: number, offset: number): Promise<IncidentReport[]> {
  return townSosQuery(scope, status ? eq(incidentReportsTable.status, status) : undefined)
    .orderBy(desc(incidentReportsTable.createdAt))
    .limit(limit)
    .offset(offset);
}

/** GET /incidents/:id for a municipal admin; null when missing, not an SOS or out of town. */
export async function townSosById(scope: AdminScope, id: number): Promise<IncidentReport | null> {
  const [row] = await townSosQuery(scope, eq(incidentReportsTable.id, id));
  return row ?? null;
}
