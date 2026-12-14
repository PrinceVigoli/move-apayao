import { Router, type IRouter } from "express";
import { z } from "zod";
import { auditLogsTable, db, hashPassword, usersTable } from "@workspace/db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { sensitiveActionLimiter } from "../lib/rate-limit";

export const CreateAdminBody = z.object({
  fullName: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(12).max(200),
}).strict();

const router: IRouter = Router();

router.post("/auth/admins", requireAuth, requireRole("superadmin"), sensitiveActionLimiter, async (req, res): Promise<void> => {
  const parsed = CreateAdminBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }
  const { fullName, email, password } = parsed.data;
  const passwordHash = await hashPassword(password);
  const user = await db.transaction(async (trx) => {
    // Role is fixed server-side. Existing accounts are never promoted or overwritten.
    const [created] = await trx.insert(usersTable).values({
      fullName, email, passwordHash, role: "admin", isActive: true,
    }).onConflictDoNothing({ target: usersTable.email }).returning({
      id: usersTable.id, fullName: usersTable.fullName, email: usersTable.email,
      role: usersTable.role, isActive: usersTable.isActive, createdAt: usersTable.createdAt,
    });
    if (!created) return null;
    await trx.insert(auditLogsTable).values({
      actorUserId: (req as AuthenticatedRequest).user.id,
      action: "user.admin_created", targetUserId: created.id,
      metadata: { role: "admin" },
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
