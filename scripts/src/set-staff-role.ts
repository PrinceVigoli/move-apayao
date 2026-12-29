import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const directory = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(directory, "../../artifacts/api-server/.env.local") });
dotenv.config({ path: path.resolve(directory, "../../artifacts/api-server/.env") });

const values = Object.fromEntries(
  process.argv.slice(2).flatMap((argument) => {
    const match = /^--([^=]+)=(.+)$/.exec(argument);
    return match ? [[match[1]!, match[2]!.trim()]] : [];
  }),
);

const email = values.email?.toLowerCase();
const role = values.role;
const allowedRoles = ["admin", "superadmin", "developer"] as const;

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not configured");
  if (!email) throw new Error("Use --email=person@example.com");
  if (!allowedRoles.includes(role as (typeof allowedRoles)[number])) {
    throw new Error("Use --role=admin, --role=superadmin, or --role=developer");
  }

  const [{ eq }, { auditLogsTable, db, devicePushTokensTable, refreshTokensTable, usersTable }] = await Promise.all([
    import("drizzle-orm"),
    import("@workspace/db"),
  ]);

  const result = await db.transaction(async (trx) => {
    // Locked, so a wellness grant can't land between this read and the role change.
    const [existing] = await trx.select().from(usersTable).where(eq(usersTable.email, email)).for("update");
    if (!existing) return null;
    if (!existing.isActive) throw new Error("The target account is inactive");
    // Part 13: the stored grant only matters on an admin account (a superadmin
    // can always view). Any other role loses it now, so a later change back to
    // admin, from developer or from superadmin, needs a fresh, audited grant
    // instead of silently reviving the old one.
    const clearWellness = role !== "admin" && existing.canViewWellness;
    const [updated] = await trx
      .update(usersTable)
      .set({ role: role!, ...(clearWellness ? { canViewWellness: false } : {}), updatedAt: new Date() })
      .where(eq(usersTable.id, existing.id))
      .returning({ email: usersTable.email, role: usersTable.role });
    if (clearWellness) {
      // No signed-in actor here: the account itself, with the script named, as configure-fixed-loop does.
      await trx.insert(auditLogsTable).values({
        actorUserId: existing.id,
        targetUserId: existing.id,
        action: "user.wellness_access_changed",
        metadata: {
          canViewWellness: false,
          previous: true,
          reason: "role_changed",
          from: existing.role,
          to: role,
          provisioningScript: "set-staff-role",
        },
      });
    }
    await trx.delete(refreshTokensTable).where(eq(refreshTokensTable.userId, existing.id));
    // The Privacy Notice says that an SOS reaches the office on the admin page
    // and by email. An account that came from an app would still get it on a phone.
    const removedPhones = await trx
      .delete(devicePushTokensTable)
      .where(eq(devicePushTokensTable.userId, existing.id))
      .returning({ id: devicePushTokensTable.id });
    return {
      previousRole: existing.role,
      updated: updated!,
      clearedWellness: clearWellness,
      removedPhones: removedPhones.length,
    };
  });

  if (!result) throw new Error(`No account exists for ${email}`);
  console.log(
    `Role changed for ${result.updated.email}: ${result.previousRole} -> ${result.updated.role}. Existing sessions were revoked.`,
  );
  if (result.clearedWellness) console.log("Wellness access was cleared (audited user.wellness_access_changed).");
  console.log(`Registered phones removed: ${result.removedPhones}.`);
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });

