import { pgTable, text, uuid, timestamp, boolean, index, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { municipalityCheck } from "./municipalities";
import { z } from "zod/v4";

export const usersTable = pgTable(
  "users",
  {
    // Self-generated. Previously mirrored Supabase's auth.users.id; auth is
    // now handled entirely by this API against our own Postgres.
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull().unique(),
    // Users can sign in with EITHER email or phone, so phone is unique too
    // when present. Nullable because email remains the required identifier.
    phone: text("phone").unique(),
    // scrypt hash — see api-server/src/lib/password.ts for the format.
    // Nullable so an admin can pre-create an account that has no password yet.
    passwordHash: text("password_hash"),
    fullName: text("full_name"),
    role: text("role").notNull().default("passenger"),
    // Part 14: the town a municipal_admin is bound to (required for that role,
    // see the check below). Null for every other role.
    municipality: text("municipality"),
    avatarUrl: text("avatar_url"),
    isActive: boolean("is_active").notNull().default(true),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    termsAcceptedAt: timestamp("terms_accepted_at", { withTimezone: true }),
    termsVersion: text("terms_version"),
    // Privacy notice consent is separate from the Terms (RA 10173). Null means
    // the user has not agreed to any privacy notice version and is asked again.
    privacyVersion: text("privacy_version"),
    privacyAcceptedAt: timestamp("privacy_accepted_at", { withTimezone: true }),
    ageConfirmedAt: timestamp("age_confirmed_at", { withTimezone: true }),
    // Part 13: a superadmin grants this to an admin account to see driver
    // wellness data. Superadmins can always view; no other role ever can.
    canViewWellness: boolean("can_view_wellness").notNull().default(false),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    phoneIdx: index("users_phone_idx").on(table.phone),
    deletedAccountCheck: check("users_deleted_account_check", sql`${table.deletedAt} is null or (${table.isActive} = false and ${table.passwordHash} is null and ${table.phone} is null and ${table.fullName} is null and ${table.avatarUrl} is null)`),
    roleCheck: check(
      "users_role_check",
      sql`${table.role} in ('passenger', 'driver_applicant', 'driver', 'admin', 'superadmin', 'developer', 'municipal_admin')`,
    ),
    municipalityCheck: check("users_municipality_check", municipalityCheck(table.municipality)),
    municipalAdminMunicipalityCheck: check(
      "users_municipal_admin_municipality_check",
      sql`${table.role} <> 'municipal_admin' or ${table.municipality} is not null`,
    ),
  }),
);

export const insertUserSchema = createInsertSchema(usersTable).omit({
  createdAt: true,
  updatedAt: true,
});
export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof usersTable.$inferSelect;
