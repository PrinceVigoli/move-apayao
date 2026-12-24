import { eq, inArray, sql } from "drizzle-orm";
import { auditLogsTable, db, driverProfilesTable, officePhonesTable, type OfficePhoneArea } from "@workspace/db";
import { scopeForAudit, type AdminScope } from "./admin-scope";
import { numberForTown, officePhoneList, officePhoneView } from "./office-phone";

export async function listOfficePhones(scope: AdminScope) {
  return officePhoneList(scope, await db.select().from(officePhonesTable));
}

/**
 * Saves a cleaned number, or removes it with null, and audits the change in
 * the same transaction. The lock makes two admins who save the same area at
 * once go one after the other, also while the area has no row to lock, so
 * the audit's "before" is always the number that was replaced.
 */
export async function saveOfficePhone(actorId: string, scope: AdminScope, area: OfficePhoneArea, phone: string | null) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`office-phone:${area}`}))`);
    const [current] = await tx.select().from(officePhonesTable).where(eq(officePhonesTable.area, area));
    if ((current?.phone ?? null) === phone) return officePhoneView(area, current);

    let saved: typeof current | undefined;
    if (phone === null) {
      await tx.delete(officePhonesTable).where(eq(officePhonesTable.area, area));
    } else {
      const set = {
        phone,
        updatedBy: actorId,
        updatedByArea: scope.kind === "province" ? "province" : scope.municipality,
        updatedAt: new Date(),
      };
      [saved] = await tx
        .insert(officePhonesTable)
        .values({ area, ...set })
        .onConflictDoUpdate({ target: officePhonesTable.area, set })
        .returning();
    }
    await tx.insert(auditLogsTable).values({
      actorUserId: actorId,
      action: "office_phone.updated",
      metadata: { area, before: current?.phone ?? null, after: phone, scope: scopeForAudit(scope) },
    });
    return officePhoneView(area, saved);
  });
}

/** The number for a signed-in driver or applicant, from the town in their own profile (none is fine). */
export async function driverOfficePhone(driverId: string): Promise<string | null> {
  const [profile] = await db
    .select({ municipality: driverProfilesTable.municipality })
    .from(driverProfilesTable)
    .where(eq(driverProfilesTable.userId, driverId));
  const town = profile?.municipality ?? null;
  const rows = await db
    .select({ area: officePhonesTable.area, phone: officePhonesTable.phone })
    .from(officePhonesTable)
    .where(inArray(officePhonesTable.area, ["province", ...(town ? [town] : [])]));
  return numberForTown(town, rows);
}
