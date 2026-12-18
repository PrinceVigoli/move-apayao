import { Router, type IRouter } from "express";
import { z } from "zod";
import { APAYAO_MUNICIPALITIES, auditLogsTable, db, hashPassword, usersTable } from "@workspace/db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { sensitiveActionLimiter } from "../lib/rate-limit";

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
    role: z.enum(["admin", "municipal_admin"]).default("admin"),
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

export default router;
