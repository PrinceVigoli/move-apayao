import { eq, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { auditLogsTable, usersTable } from "@workspace/db";
import { PRIVACY_VERSION, TERMS_VERSION, isVersionNewerThanServer } from "./consent";

export interface RecordConsentInput {
  termsVersion: string;
  privacyVersion: string;
  ageConfirmed?: true;
}

export type RecordConsentResult =
  | { ok: true; user: typeof usersTable.$inferSelect }
  | { ok: false; status: 400 | 404; error: string };

/**
 * Records agreement to the current Terms and Privacy Notice. Versions only
 * move forward (GREATEST, C13) and a timestamp moves only when its version is
 * strictly newer, so a retry keeps the original consent time. Stamps use DB
 * now() (rule 9). One transaction with the audit row.
 */
export async function recordConsent(userId: string, body: RecordConsentInput): Promise<RecordConsentResult> {
  if (
    isVersionNewerThanServer(body.termsVersion, TERMS_VERSION) ||
    isVersionNewerThanServer(body.privacyVersion, PRIVACY_VERSION)
  ) {
    return { ok: false, status: 400, error: "Unsupported terms or privacy version. Please update the app." };
  }

  return db.transaction(async (trx): Promise<RecordConsentResult> => {
    const [current] = await trx.select().from(usersTable).where(eq(usersTable.id, userId)).for("update");
    if (!current) return { ok: false, status: 404, error: "Profile not found" };
    if (!current.ageConfirmedAt && !body.ageConfirmed) {
      return { ok: false, status: 400, error: "Please confirm you are 18 or older, or have a guardian's permission." };
    }

    const [updated] = await trx
      .update(usersTable)
      .set({
        termsVersion: sql`greatest(coalesce(${usersTable.termsVersion}, ''), ${body.termsVersion})`,
        termsAcceptedAt: sql`case when coalesce(${usersTable.termsVersion}, '') < ${body.termsVersion} then now() else ${usersTable.termsAcceptedAt} end`,
        privacyVersion: sql`greatest(coalesce(${usersTable.privacyVersion}, ''), ${body.privacyVersion})`,
        privacyAcceptedAt: sql`case when coalesce(${usersTable.privacyVersion}, '') < ${body.privacyVersion} then now() else ${usersTable.privacyAcceptedAt} end`,
        ageConfirmedAt: sql`coalesce(${usersTable.ageConfirmedAt}, now())`,
        updatedAt: sql`now()`,
      })
      .where(eq(usersTable.id, userId))
      .returning();
    await trx.insert(auditLogsTable).values({
      actorUserId: userId,
      targetUserId: userId,
      action: "user.consent_updated",
      metadata: {
        termsVersion: updated!.termsVersion,
        privacyVersion: updated!.privacyVersion,
        ageConfirmed: body.ageConfirmed === true,
      },
    });
    return { ok: true, user: updated! };
  });
}
