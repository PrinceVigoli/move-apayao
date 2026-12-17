import { and, eq, inArray } from "drizzle-orm";
import { auditLogsTable, db, incidentReportsTable, usersTable, type IncidentReport } from "@workspace/db";
import type { Transaction } from "./driver-lock";
import { sendPushToUser } from "./push";

type IncidentInsert = typeof incidentReportsTable.$inferInsert;

/**
 * Inserts an incident report and its `incident.reported` audit row inside
 * `trx`, so the report commits (or rolls back) with the change it records.
 */
export async function insertIncidentReport(trx: Transaction, values: IncidentInsert): Promise<IncidentReport> {
  const [created] = await trx.insert(incidentReportsTable).values(values).returning();
  await trx.insert(auditLogsTable).values({
    actorUserId: values.reporterId,
    action: "incident.reported",
    metadata: {
      incidentId: created!.id,
      severity: created!.severity,
      type: created!.type,
      tripId: created!.tripId,
    },
  });
  return created!;
}

function incidentPushBody(report: IncidentReport): string {
  if (report.type === "safety_report") {
    return `Safety review needed${report.tripId ? ` for cancelled trip #${report.tripId}` : ""}.`;
  }
  return `${report.type.replace("_", " ")} reported${report.tripId ? ` on trip #${report.tripId}` : ""}.`;
}

/**
 * Pushes a high or critical incident to every active admin. Run after the
 * report committed (rule 22); never throws.
 */
export async function notifyStaffOfIncident(report: IncidentReport): Promise<void> {
  if (!["high", "critical"].includes(report.severity)) return;
  const staff = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(and(inArray(usersTable.role, ["admin", "superadmin"]), eq(usersTable.isActive, true)))
    .catch(() => []);
  for (const member of staff) {
    void sendPushToUser(member.id, {
      title: `${report.severity === "critical" ? "Critical" : "High-priority"} incident`,
      body: incidentPushBody(report),
      data: { type: "incident", incidentId: report.id },
    });
  }
}
