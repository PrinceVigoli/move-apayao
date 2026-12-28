import { Router, type IRouter } from "express";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  APAYAO_MUNICIPALITIES,
  auditLogsTable,
  db,
  devicePushTokensTable,
  hashPassword,
  incidentReportsTable,
  passwordResetTokensTable,
  usersTable,
} from "@workspace/db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { sensitiveActionLimiter } from "../lib/rate-limit";
import { revokeAllUserSessions } from "../lib/tokens";

/** The accounts that a superadmin makes here, and can switch off again. */
const ADMIN_ROLES = ["admin", "municipal_admin"] as const;

/**
 * Part 14: a superadmin creates a provincial `admin` (the default) or a
 * `municipal_admin` bound to one municipality. No other role can be granted
 * here, and a municipality is accepted only for a municipal admin.
 */
export const CreateAdminBody = z
  .object({
    fullName: z.string().trim().min(1).max(100),
    email: z.string().trim().toLowerCase().email().max(254),
    password: z.string().min(12).max(200),
    role: z.enum(ADMIN_ROLES).default("admin"),
    municipality: z.enum(APAYAO_MUNICIPALITIES).optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    if (body.role === "municipal_admin" && !body.municipality) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["municipality"], message: "A municipal admin needs a municipality" });
    }
    if (body.role === "admin" && body.municipality) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["municipality"], message: "Only a municipal admin has a municipality" });
    }
  });

const router: IRouter = Router();

router.post("/auth/admins", requireAuth, requireRole("superadmin"), sensitiveActionLimiter, async (req, res): Promise<void> => {
  const parsed = CreateAdminBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }
  const { fullName, email, password, role } = parsed.data;
  const municipality = role === "municipal_admin" ? parsed.data.municipality! : null;
  const passwordHash = await hashPassword(password);
  const user = await db.transaction(async (trx) => {
    // Role comes only from the allow-list above. Existing accounts are never promoted or overwritten.
    const [created] = await trx.insert(usersTable).values({
      fullName, email, passwordHash, role, municipality, isActive: true,
    }).onConflictDoNothing({ target: usersTable.email }).returning({
      id: usersTable.id, fullName: usersTable.fullName, email: usersTable.email,
      role: usersTable.role, municipality: usersTable.municipality,
      isActive: usersTable.isActive, createdAt: usersTable.createdAt,
    });
    if (!created) return null;
    await trx.insert(auditLogsTable).values({
      actorUserId: (req as AuthenticatedRequest).user.id,
      action: "user.admin_created", targetUserId: created.id,
      metadata: { role, municipality },
    });
    return created;
  });
  if (!user) {
    res.status(409).json({ error: "An account with this email already exists. Use a different email." });
    return;
  }
  res.status(201).json({ user });
});

export const OfficeAccountAccessBody = z.object({ active: z.boolean() }).strict();

/**
 * PATCH /api/admin/users/:id/access — `{ active }`, superadmin only. Off: the
 * person is signed out everywhere, can't sign in and gets no link for a new
 * password. An SOS they had taken is open again, so it rings for the others.
 * On: they sign in with their old password again.
 */
router.patch(
  "/admin/users/:id/access",
  requireAuth,
  requireRole("superadmin"),
  sensitiveActionLimiter,
  async (req, res): Promise<void> => {
    const id = z.string().uuid().safeParse(req.params.id);
    const body = OfficeAccountAccessBody.safeParse(req.body ?? {});
    if (!id.success || !body.success) {
      res.status(400).json({ error: "Send { active: true | false } for a valid user." });
      return;
    }
    const { active } = body.data;
    const outcome = await db.transaction(async (trx) => {
      // The account is locked before its sessions and links, as when a session
      // is renewed (lib/tokens.ts): in different orders the two could deadlock.
      const [account] = await trx
        .select({
          id: usersTable.id,
          role: usersTable.role,
          municipality: usersTable.municipality,
          isActive: usersTable.isActive,
          deletedAt: usersTable.deletedAt,
        })
        .from(usersTable)
        .where(eq(usersTable.id, id.data))
        .for("no key update");
      if (!account) return "not_found";
      if (!(ADMIN_ROLES as readonly string[]).includes(account.role)) return "not_office";
      if (account.deletedAt) return "deleted";
      if (account.isActive === active) return "ok";

      await trx.update(usersTable).set({ isActive: active, updatedAt: new Date() }).where(eq(usersTable.id, account.id));
      // Also when it is switched on: a sign-in or a request for a link that was
      // under way at the moment of the switch-off must not come back to life.
      await revokeAllUserSessions(account.id, trx);
      await trx
        .update(passwordResetTokensTable)
        .set({ usedAt: new Date() })
        .where(and(eq(passwordResetTokensTable.userId, account.id), isNull(passwordResetTokensTable.usedAt)));
      await trx.delete(devicePushTokensTable).where(eq(devicePushTokensTable.userId, account.id));
      const openAgain = active
        ? []
        : await trx
            .update(incidentReportsTable)
            .set({ status: "open", acknowledgedBy: null, acknowledgedAt: null })
            .where(
              and(
                eq(incidentReportsTable.type, "sos"),
                eq(incidentReportsTable.status, "reviewing"),
                eq(incidentReportsTable.acknowledgedBy, account.id),
              ),
            )
            .returning({ id: incidentReportsTable.id });
      await trx.insert(auditLogsTable).values({
        actorUserId: (req as AuthenticatedRequest).user.id,
        targetUserId: account.id,
        action: "user.access_changed",
        metadata: {
          active,
          role: account.role,
          municipality: account.municipality,
          ...(openAgain.length > 0 && { sosOpenAgain: openAgain.map(({ id }) => id) }),
        },
      });
      return "ok";
    });
    if (outcome === "not_found") {
      res.status(404).json({ error: "User not found." });
      return;
    }
    if (outcome === "not_office") {
      res.status(409).json({ error: "Only the accounts of provincial and town admins can be switched off here.", code: "ACCOUNT_NOT_OFFICE" });
      return;
    }
    if (outcome === "deleted") {
      res.status(409).json({ error: "This account was deleted. It can't be switched on again.", code: "ACCOUNT_DELETED" });
      return;
    }
    res.json({ user: { id: id.data, isActive: active } });
  },
);

export default router;
