import { and, eq, sql } from "drizzle-orm";
import { auditLogsTable, db, emergencyPhonesTable, type EmergencyPhoneKind, type OfficePhoneArea } from "@workspace/db";
import { scopeForAudit, type AdminScope } from "./admin-scope";
import { emergencyPhoneList, emergencyPhoneView } from "./emergency-phone";

export async function listEmergencyPhones(scope: AdminScope) {
  return emergencyPhoneList(scope, await db.select().from(emergencyPhonesTable));
}

/**
 * Saves a cleaned number, or removes it with null, and audits the change in
 * the same transaction. The lock makes two admins who save the same number at
 * once go one after the other, also while there is no row to lock, so the
 * audit's "before" is always the number that was replaced.
 */
export async function saveEmergencyPhone(
  actorId: string,
  scope: AdminScope,
  area: OfficePhoneArea,
  kind: EmergencyPhoneKind,
  phone: string | null,
) {
  const thisNumber = and(eq(emergencyPhonesTable.area, area), eq(emergencyPhonesTable.kind, kind));
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`emergency-phone:${area}:${kind}`}))`);
    const [current] = await tx.select().from(emergencyPhonesTable).where(thisNumber);
    if ((current?.phone ?? null) === phone) return emergencyPhoneView(area, kind, current);

    let saved: typeof current | undefined;
    if (phone === null) {
      await tx.delete(emergencyPhonesTable).where(thisNumber);
    } else {
      const set = {
        phone,
        updatedBy: actorId,
        updatedByArea: scope.kind === "province" ? ("province" as const) : (scope.municipality as OfficePhoneArea),
        updatedAt: new Date(),
      };
      [saved] = await tx
        .insert(emergencyPhonesTable)
        .values({ area, kind, ...set })
        .onConflictDoUpdate({ target: [emergencyPhonesTable.area, emergencyPhonesTable.kind], set })
        .returning();
    }
    await tx.insert(auditLogsTable).values({
      actorUserId: actorId,
      action: "emergency_phone.updated",
      metadata: { area, kind, before: current?.phone ?? null, after: phone, scope: scopeForAudit(scope) },
    });
    return emergencyPhoneView(area, kind, saved);
  });
}
