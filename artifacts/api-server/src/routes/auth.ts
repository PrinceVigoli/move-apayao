import { Router, type IRouter, type Request, type Response } from "express";
import { and, desc, eq, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  usersTable,
  driverProfilesTable,
  fareWalletsTable,
  APAYAO_MUNICIPALITIES,
  auditLogsTable,
  subscriptionsTable,
  passwordResetTokensTable,
  tripsTable,
  devicePushTokensTable,
  hashPassword,
  verifyPassword,
  needsRehash,
} from "@workspace/db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { parsePagination } from "../lib/http";
import { sensitiveActionLimiter, signInAddressLimiter, signInLimiter } from "../lib/rate-limit";
import { WHOLE_PHONE, normaliseEmail, normalisePhone, signInSearch } from "../lib/sign-in";
import { defaultCapacityForVehicleType } from "../lib/vehicle-capacity";
import {
  issueSession,
  rotateRefreshToken,
  signOutToken,
  hasOtherSessionInUse,
  revokeAllUserSessions,
  RefreshTokenError,
  hashToken,
  STAFF_REFRESH_COOKIE,
} from "../lib/tokens";
import { adminSiteUrl } from "../lib/admin-site";
import { mailErrorCode, sendPasswordResetEmail } from "../lib/mailer";
import { randomBytes, randomInt } from "node:crypto";
import { z } from "zod";
import { serviceClassForVehicleType, type ServiceClass } from "../lib/service-class";
import { appForServiceClass, appFromRequest, wrongAppBody, type DriverApp } from "../lib/app-variant";
import { afterDriverShiftEnded, endDriverShift, goOffline } from "../lib/driver-availability";
import { withDriverLock } from "../lib/driver-lock";
import { validProfilePhoto } from "../lib/profile-photo";
import {
  LEGAL_VERSION_PATTERN,
  PRIVACY_VERSION,
  TERMS_VERSION,
  consentFieldsForRegister,
  isVersionNewerThanServer,
} from "../lib/consent";
import { recordConsent } from "../lib/consent-db";

const router: IRouter = Router();

const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000; // 1 hour
/** Per account. The mail account can only send so many emails a day, and an SOS needs them too. */
const PASSWORD_RESETS_PER_HOUR = 3;
// Part 14: a municipal admin signs in to the dashboard too; the API limits it
// to requireAdminScope() routes (lib/admin-scope.ts).
export const DASHBOARD_ROLES = new Set(["admin", "superadmin", "developer", "municipal_admin"]);

function setDashboardRefreshCookie(res: Response, token: string): void {
  res.cookie(STAFF_REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: process.env.NODE_ENV === "production" ? "strict" : "lax",
    path: "/api/auth",
    maxAge: 30 * 24 * 60 * 60 * 1000,
  });
}

function clearDashboardRefreshCookie(res: Response): void {
  res.clearCookie(STAFF_REFRESH_COOKIE, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: process.env.NODE_ENV === "production" ? "strict" : "lax",
    path: "/api/auth",
  });
}

/** Ends any driver shift (and terminal queue place) when the account's sessions end. */
async function takeAccountOutOfDriverPool(userId: string): Promise<void> {
  await goOffline(userId);
}

/** Length beats character-class rules; keep the floor simple and honest. */
const passwordSchema = z.string().min(8, "Password must be at least 8 characters").max(200);

/** An office account reads and changes what belongs to everybody, so it needs more than the 8 of the apps. */
const OFFICE_PASSWORD_MIN = 12;

/** Why an account of this role can't take this new password; null when it can. */
export function officePasswordProblem(role: string, password: string): string | null {
  return DASHBOARD_ROLES.has(role) && password.length < OFFICE_PASSWORD_MIN
    ? `Use at least ${OFFICE_PASSWORD_MIN} characters for an office account.`
    : null;
}

/** Also for a link that was used a moment ago: the answer can get lost, and the person tries again with the new password already set. */
const DEAD_LINK =
  "This link does not work any more. If you have just set a new password, sign in with it. If not, use the link in the newest email, or ask for a new one where you sign in.";

/** What an office account can do reaches the whole province, so a new password of one leaves a line in the audit log. */
async function auditOfficePassword(trx: Pick<typeof db, "insert">, userId: string, via: "link" | "signed_in"): Promise<void> {
  await trx.insert(auditLogsTable).values({ actorUserId: userId, targetUserId: userId, action: "user.password_changed", metadata: { via } });
}

const phoneSchema = z
  .string()
  .trim()
  .regex(WHOLE_PHONE, "Type the whole phone number.")
  .max(20)
  .regex(/^[0-9+\-\s()]+$/, "Phone number contains invalid characters");

/** The password hash must never leave the server, even to the account owner. */
function publicUser(u: typeof usersTable.$inferSelect) {
  const { passwordHash: _omit, ...rest } = u;
  return rest;
}

/* ------------------------------------------------------------------ */
/* Register                                                            */
/* ------------------------------------------------------------------ */

export const RegisterBody = z
  .object({
    email: z.string().email(),
    password: passwordSchema,
    fullName: z.string().trim().min(1),
    phone: phoneSchema.optional(),
    // Public callers may apply to drive, but only an administrator can grant
    // the privileged "driver" role.
    role: z.enum(["passenger", "driver_applicant"]),
    vehicleType: z.string().trim().min(1).optional(),
    licenseNumber: z.string().trim().min(1).optional(),
    plateNumber: z.string().trim().min(1).optional(),
    vehicleColor: z.string().trim().min(1).optional(),
    // Part 14: where a driver operates. Required from the new driver apps
    // (X-Move-App, checked in the handler); ignored for a passenger.
    municipality: z.enum(APAYAO_MUNICIPALITIES).optional(),
    acceptedTerms: z.literal(true, {
      message: "You must accept the Terms and Privacy Policy",
    }),
    termsVersion: z.string().trim().regex(LEGAL_VERSION_PATTERN, "Invalid terms version").default("2026-10-30"),
    // Privacy consent is separate from the Terms. Old apps omit all three.
    acceptedPrivacy: z.literal(true, { message: "You must agree to the Privacy Notice" }).optional(),
    privacyVersion: z.string().trim().regex(LEGAL_VERSION_PATTERN, "Invalid privacy version").optional(),
    ageConfirmed: z.literal(true, { message: "Age confirmation must be true" }).optional(),
  })
  .superRefine((body, ctx) => {
    if (body.acceptedPrivacy && !body.privacyVersion) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["privacyVersion"],
        message: "privacyVersion is required when acceptedPrivacy is sent",
      });
    }
    if (body.privacyVersion && isVersionNewerThanServer(body.privacyVersion, PRIVACY_VERSION)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["privacyVersion"],
        message: "Unsupported privacy version",
      });
    }
    if (isVersionNewerThanServer(body.termsVersion, TERMS_VERSION)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["termsVersion"],
        message: "Unsupported terms version",
      });
    }
    if (body.role !== "driver_applicant") return;
    for (const field of ["vehicleType", "licenseNumber", "plateNumber"] as const) {
      if (!body[field]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message: `${field} is required for driver applications`,
        });
      }
    }
  });

/**
 * The vehicle columns of a new driver profile. The c-trike app only signs up
 * c-trikes (R10): a type that maps to another class is stored as "c-trike"
 * with the c-trike default capacity, so no icon or label ever shows an
 * e-trike for a c-trike account. Other callers keep the type they sent.
 */
function driverVehicleForRegister(vehicleType: string, callerApp: DriverApp | null) {
  if (callerApp === "trike-driver") {
    const type = serviceClassForVehicleType(vehicleType) === "ctrike" ? vehicleType : "c-trike";
    return { vehicleType: type, capacity: defaultCapacityForVehicleType(type), serviceClass: "ctrike" as const };
  }
  return {
    vehicleType,
    capacity: defaultCapacityForVehicleType(vehicleType),
    serviceClass: serviceClassForVehicleType(vehicleType),
  };
}

/**
 * POST /api/auth/register
 *
 * Creates the account and signs the user straight in. All writes (user,
 * wallet, optional driver profile) share one transaction so a failure
 * partway through cannot leave a user without a wallet.
 */
router.post("/auth/register", sensitiveActionLimiter, async (req, res): Promise<void> => {
  const parsed = RegisterBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }
  const body = parsed.data;

  // A driver app only registers its own vehicle types. Checked before any write.
  // The c-trike app registers c-trikes whatever it sends (R10): e-trike
  // drivers sign up in the LGU Driver app now.
  const callerApp = appFromRequest(req);
  if (
    callerApp &&
    callerApp !== "trike-driver" &&
    body.role === "driver_applicant" &&
    appForServiceClass(serviceClassForVehicleType(body.vehicleType)) !== callerApp
  ) {
    res.status(400).json({ error: "This vehicle type is not available in this app." });
    return;
  }
  // The new driver apps must send a municipality. The installed app (no
  // header) keeps working; its drivers choose one later in the new app.
  if (callerApp && body.role === "driver_applicant" && !body.municipality) {
    res.status(400).json({ error: "Choose the municipality where you operate." });
    return;
  }

  const email = normaliseEmail(body.email);
  const phone = body.phone ? normalisePhone(body.phone) : undefined;

  const [existing] = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(
      phone
        ? or(eq(usersTable.email, email), eq(usersTable.phone, phone))
        : eq(usersTable.email, email),
    );

  if (existing) {
    res.status(409).json({ error: "An account with that email or phone already exists" });
    return;
  }

  const passwordHash = await hashPassword(body.password);
  const now = new Date();

  const { user } = await db.transaction(async (trx) => {
    const [created] = await trx
      .insert(usersTable)
      .values({
        email,
        phone,
        passwordHash,
        fullName: body.fullName,
        role: body.role,
        ...consentFieldsForRegister(body, now),
      })
      .returning();

    await trx.insert(fareWalletsTable).values({ userId: created!.id });

    if (body.role === "driver_applicant") {
      const vehicle = driverVehicleForRegister(body.vehicleType!, callerApp);
      await trx.insert(driverProfilesTable).values({
        userId: created!.id,
        ...vehicle,
        licenseNumber: body.licenseNumber!,
        plateNumber: body.plateNumber!,
        vehicleColor: body.vehicleColor,
        municipality: body.municipality ?? null,
        approvalStatus: "pending",
      });
    }

    return { user: created! };
  });

  const session = await issueSession(user, req.headers["user-agent"]);
  req.log.info({ userId: user.id, role: body.role }, "User registered");
  res.status(201).json({ user: publicUser(user), ...session });
});

/* ------------------------------------------------------------------ */
/* Consent                                                             */
/* ------------------------------------------------------------------ */

const ConsentBody = z.object({
  termsVersion: z.string().trim().regex(LEGAL_VERSION_PATTERN, "Invalid terms version"),
  privacyVersion: z.string().trim().regex(LEGAL_VERSION_PATTERN, "Invalid privacy version"),
  acceptedTerms: z.literal(true, { message: "You must agree to the Terms of Service" }),
  acceptedPrivacy: z.literal(true, { message: "You must agree to the Privacy Notice" }),
  ageConfirmed: z.literal(true, { message: "Age confirmation must be true" }).optional(),
});

/**
 * POST /api/auth/consent
 *
 * Records agreement to the current Terms and Privacy Notice (re-consent).
 * One UPDATE keeps the greater of the stored and submitted versions (C13), so
 * an older build can never move a version backwards, and a retry is harmless.
 * A version newer than this server's own is rejected.
 */
router.post("/auth/consent", requireAuth, async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;
  const parsed = ConsentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }
  const result = await recordConsent(authReq.user.id, parsed.data);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ user: publicUser(result.user) });
});

/* ------------------------------------------------------------------ */
/* Login                                                              */
/* ------------------------------------------------------------------ */

const LoginBody = z.object({
  /** Either an email address or a phone number. */
  identifier: z.string().min(3),
  password: z.string().min(1),
  client: z.enum(["mobile", "dashboard"]).optional(),
});

/**
 * POST /api/auth/login
 *
 * Accepts email OR phone. Every failure returns the same message: telling a
 * caller "no such account" versus "wrong password" hands them a way to
 * enumerate who is registered.
 */
router.post("/auth/login", signInAddressLimiter, signInLimiter, async (req, res): Promise<void> => {
  const parsed = LoginBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }

  const search = signInSearch(parsed.data.identifier);
  const [user] = search
    ? await db.select().from(usersTable).where(eq(usersTable[search.by], search.value))
    : [];

  // Runs even when the user is missing so the response time doesn't reveal
  // whether the account exists.
  const ok = await verifyPassword(parsed.data.password, user?.passwordHash);

  if (!user || !ok) {
    res.status(401).json({ error: "Incorrect email/phone or password" });
    return;
  }
  if (!user.isActive) {
    // Only somebody with the right password reads this.
    const office = DASHBOARD_ROLES.has(user.role);
    res.status(403).json({
      error: office ? "This account is switched off. Only a superadmin can switch it on again." : "This account has been deactivated",
    });
    return;
  }
  if (parsed.data.client === "dashboard" && !DASHBOARD_ROLES.has(user.role)) {
    res.status(403).json({ error: "This account does not have dashboard access" });
    return;
  }

  // A driver app only signs in its own drivers (applicants included). Checked
  // before any write or token so a wrong-app attempt leaves no trace.
  const callerApp = appFromRequest(req);
  if (callerApp && (user.role === "driver" || user.role === "driver_applicant")) {
    const [profile] = await db
      .select({
        serviceClass: driverProfilesTable.serviceClass,
        vehicleType: driverProfilesTable.vehicleType,
      })
      .from(driverProfilesTable)
      .where(eq(driverProfilesTable.userId, user.id));
    if (profile) {
      const serviceClass = (profile.serviceClass ??
        serviceClassForVehicleType(profile.vehicleType)) as ServiceClass;
      const accountApp = appForServiceClass(serviceClass);
      if (accountApp !== callerApp) {
        res.status(403).json(wrongAppBody(accountApp));
        return;
      }
    }
  }

  // Transparently upgrade hashes that predate a parameter increase.
  if (needsRehash(user.passwordHash)) {
    const rehashed = await hashPassword(parsed.data.password);
    await db.update(usersTable).set({ passwordHash: rehashed }).where(eq(usersTable.id, user.id));
  }

  await db.update(usersTable).set({ lastLoginAt: new Date() }).where(eq(usersTable.id, user.id));

  const [driverApplication] = await db
    .select({
      status: driverProfilesTable.approvalStatus,
      reason: driverProfilesTable.reviewReason,
    })
    .from(driverProfilesTable)
    .where(eq(driverProfilesTable.userId, user.id));
  const session = await issueSession(user, req.headers["user-agent"]);
  if (parsed.data.client === "dashboard") {
    setDashboardRefreshCookie(res, session.refreshToken);
  }
  res.json({
    user: {
      ...publicUser(user),
      driverApplicationStatus: driverApplication?.status,
      driverApplicationReason: driverApplication?.reason,
    },
    accessToken: session.accessToken,
    expiresIn: session.expiresIn,
    ...(parsed.data.client === "dashboard" ? {} : { refreshToken: session.refreshToken }),
  });
});

/* ------------------------------------------------------------------ */
/* Refresh / logout                                                    */
/* ------------------------------------------------------------------ */

const RefreshBody = z.object({ refreshToken: z.string().min(10) });

router.post("/auth/refresh", async (req, res): Promise<void> => {
  const parsed = RefreshBody.safeParse(req.body);
  const cookieToken = req.cookies?.[STAFF_REFRESH_COOKIE] as string | undefined;
  const rawToken = cookieToken ?? (parsed.success ? parsed.data.refreshToken : undefined);
  if (!rawToken) {
    res.status(401).json({ error: "Session expired, please sign in again" });
    return;
  }

  try {
    const session = await rotateRefreshToken(
      rawToken,
      async (userId, on) => {
        const [u] = await on
          .select({
            id: usersTable.id,
            email: usersTable.email,
            role: usersTable.role,
            isActive: usersTable.isActive,
          })
          .from(usersTable)
          .where(eq(usersTable.id, userId));
        return u;
      },
      req.headers["user-agent"],
      req.ip,
    );
    if (cookieToken) {
      setDashboardRefreshCookie(res, session.refreshToken);
      res.json({ accessToken: session.accessToken, expiresIn: session.expiresIn });
    } else {
      res.json(session);
    }
  } catch (err) {
    if (err instanceof RefreshTokenError) {
      if (err.userId) await takeAccountOutOfDriverPool(err.userId);
      if (cookieToken) clearDashboardRefreshCookie(res);
      res.status(401).json({ error: "Session expired, please sign in again" });
      return;
    }
    throw err;
  }
});

/** A push token that makes no sense must not stop the sign-out. */
const LogoutBody = RefreshBody.extend({ pushToken: z.string().trim().optional().catch(undefined) });

/**
 * POST /api/auth/logout
 *
 * May come long after the driver signed out: a phone without signal sends it
 * when it can. By then they may be on duty with another session. With
 * `pushToken` that phone gets no more notices of this account, also when the
 * session had ended before.
 */
router.post("/auth/logout", async (req, res): Promise<void> => {
  const parsed = LogoutBody.safeParse(req.body);
  const cookieToken = req.cookies?.[STAFF_REFRESH_COOKIE] as string | undefined;
  const rawToken = cookieToken ?? (parsed.success ? parsed.data.refreshToken : undefined);
  if (rawToken) {
    const owner = await signOutToken(rawToken);
    if (owner) {
      const pushToken = parsed.success ? parsed.data.pushToken : undefined;
      if (pushToken) {
        await db
          .delete(devicePushTokensTable)
          .where(and(eq(devicePushTokensTable.userId, owner.userId), eq(devicePushTokensTable.token, pushToken)));
      }
      if (!(await hasOtherSessionInUse(owner))) await takeAccountOutOfDriverPool(owner.userId);
    }
  }
  if (cookieToken) clearDashboardRefreshCookie(res);
  // Always 204 — a client signing out has nothing useful to do with the
  // information that its token was already invalid.
  res.status(204).end();
});

/** Ends every session for the signed-in user (all devices). */
router.post("/auth/logout-all", requireAuth, async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;
  await revokeAllUserSessions(authReq.user.id);
  await takeAccountOutOfDriverPool(authReq.user.id);
  res.status(204).end();
});

/* ------------------------------------------------------------------ */
/* Password reset                                                      */
/* ------------------------------------------------------------------ */

const ForgotBody = z.object({ email: z.string().email() });

/**
 * Sends the email with a new link. Only when it has left do the older links
 * stop working: until then the one from before still helps. A link that never
 * left is taken away again, so that it does not count for the hour. It does
 * count when the mail server refuses the address: it would refuse it again.
 */
async function sendNewLink(
  user: { id: string; email: string; role: string },
  linkId: string,
  resetUrl: string,
  log: Pick<Request["log"], "error">,
): Promise<void> {
  try {
    await sendPasswordResetEmail(user.email, resetUrl, { office: DASHBOARD_ROLES.has(user.role) });
  } catch (err) {
    const code = mailErrorCode(err);
    log.error({ userId: user.id, code }, "Failed to send password reset email");
    if (code !== "EENVELOPE") await db.delete(passwordResetTokensTable).where(eq(passwordResetTokensTable.id, linkId));
    return;
  }
  await db
    .update(passwordResetTokensTable)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(passwordResetTokensTable.userId, user.id),
        isNull(passwordResetTokensTable.usedAt),
        // Of two that leave at the same moment the newer one goes on working.
        sql`${passwordResetTokensTable.createdAt} < (select created_at from password_reset_tokens where id = ${linkId})`,
      ),
    );
}

/**
 * POST /api/auth/forgot-password
 *
 * Always returns the same 200 response whether or not the address is
 * registered — varying it would let anyone test which emails have accounts.
 * An account that has had its links of this hour gets it too.
 */
router.post("/auth/forgot-password", sensitiveActionLimiter, async (req, res): Promise<void> => {
  const responseNotBefore = Date.now() + 350 + randomInt(0, 100);
  const parsed = ForgotBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }
  const email = normaliseEmail(parsed.data.email);

  const [user] = await db.select().from(usersTable).where(eq(usersTable.email, email));

  if (user && user.isActive) {
    const rawToken = randomBytes(32).toString("base64url");
    const linkId = await db.transaction(async (trx) => {
      // The account is locked before its links, as when a link is used:
      // requests that come together are counted one after the other.
      await trx
        .select({ id: usersTable.id })
        .from(usersTable)
        .where(eq(usersTable.id, user.id))
        .for("no key update");
      const [lastHour] = await trx
        .select({ links: sql<number>`count(*)::int` })
        .from(passwordResetTokensTable)
        .where(
          and(
            eq(passwordResetTokensTable.userId, user.id),
            sql`${passwordResetTokensTable.createdAt} > now() - interval '1 hour'`,
          ),
        );
      // Nothing is written, so the newest link still works.
      if (lastHour!.links >= PASSWORD_RESETS_PER_HOUR) return null;

      const [link] = await trx
        .insert(passwordResetTokensTable)
        .values({
          userId: user.id,
          tokenHash: hashToken(rawToken),
          expiresAt: new Date(Date.now() + PASSWORD_RESET_TTL_MS),
        })
        .returning({ id: passwordResetTokensTable.id });
      return link!.id;
    });

    if (linkId) {
      const base =
        process.env.PASSWORD_RESET_URL_BASE ?? "https://moveapayao.gov.ph/reset-password";
      const resetUrl = `${base}?token=${rawToken}`;

      // Do not wait for SMTP only for known accounts: that would disclose
      // account existence through response timing.
      void sendNewLink(user, linkId, resetUrl, req.log).catch((err) => {
        req.log.error({ err }, "The links for a new password of this account could not be brought up to date");
      });
    } else {
      req.log.warn({ userId: user.id }, "No new password link: this account had enough of them in the last hour");
    }
  }

  const remainingDelayMs = responseNotBefore - Date.now();
  if (remainingDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, remainingDelayMs));
  }
  res.json({ message: "If that email is registered, a reset link has been sent." });
});

const ResetBody = z.object({
  token: z.string().min(10, DEAD_LINK),
  password: passwordSchema,
});

router.post("/auth/reset-password", sensitiveActionLimiter, async (req, res): Promise<void> => {
  const parsed = ResetBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }

  const tokenHash = hashToken(parsed.data.token);
  const passwordHash = await hashPassword(parsed.data.password);

  const outcome = await db.transaction(async (trx) => {
    // The account is locked before its link, as when an account is switched
    // off (admin-users.ts): in different orders the two could deadlock.
    const [account] = await trx
      .select({ role: usersTable.role, isActive: usersTable.isActive })
      .from(usersTable)
      .innerJoin(passwordResetTokensTable, eq(passwordResetTokensTable.userId, usersTable.id))
      .where(eq(passwordResetTokensTable.tokenHash, tokenHash))
      .for("no key update", { of: usersTable });

    // Serialise consumers of this token. Without the row lock, two requests
    // can both pass the unused check and race to set different passwords.
    const [row] = await trx
      .select()
      .from(passwordResetTokensTable)
      .where(
        and(
          eq(passwordResetTokensTable.tokenHash, tokenHash),
          isNull(passwordResetTokensTable.usedAt),
        ),
      )
      .for("update");

    if (!row || row.expiresAt.getTime() < Date.now() || !account?.isActive) return null;

    // Only here, where the link is known to be good: nobody else may learn that
    // it is an office account. Nothing is written yet, so the link still works.
    const problem = officePasswordProblem(account.role, parsed.data.password);
    if (problem) return { problem };

    const [claimed] = await trx
      .update(passwordResetTokensTable)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(passwordResetTokensTable.id, row.id),
          isNull(passwordResetTokensTable.usedAt),
        ),
      )
      .returning({ id: passwordResetTokensTable.id });
    if (!claimed) return null;

    await trx
      .update(usersTable)
      .set({ passwordHash, updatedAt: new Date() })
      .where(eq(usersTable.id, row.userId));

    await trx
      .update(passwordResetTokensTable)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(passwordResetTokensTable.userId, row.userId),
          isNull(passwordResetTokensTable.usedAt),
        ),
      );
    // A password change must end existing sessions, or whoever already had
    // access keeps it — which defeats the point of resetting.
    await revokeAllUserSessions(row.userId, trx);
    const office = DASHBOARD_ROLES.has(account.role);
    if (office) await auditOfficePassword(trx, row.userId, "link");
    return { userId: row.userId, office };
  });

  if (!outcome) {
    res.status(400).json({ error: DEAD_LINK });
    return;
  }
  if ("problem" in outcome) {
    res.status(400).json({ error: outcome.problem });
    return;
  }

  await takeAccountOutOfDriverPool(outcome.userId);

  req.log.info({ userId: outcome.userId }, "Password reset completed");
  // The website shows this sentence: only here it is known whose link it was.
  res.json(
    outcome.office
      ? { message: "Your password has been changed. You can now sign in on the admin page.", officeSignInUrl: adminSiteUrl("/login") }
      : { message: "Your password has been changed. You can now return to the passenger or driver app and sign in.", officeSignInUrl: null },
  );
});

const ChangePasswordBody = z.object({
  currentPassword: z.string().min(1),
  newPassword: passwordSchema,
});

router.post(
  "/auth/change-password",
  requireAuth,
  sensitiveActionLimiter,
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const parsed = ChangePasswordBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
      return;
    }

    const problem = officePasswordProblem(authReq.user.role, parsed.data.newPassword);
    if (problem) {
      res.status(400).json({ error: problem });
      return;
    }

    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, authReq.user.id));
    if (!user || !(await verifyPassword(parsed.data.currentPassword, user.passwordHash))) {
      res.status(401).json({ error: "Current password is incorrect" });
      return;
    }

    const passwordHash = await hashPassword(parsed.data.newPassword);
    await db.transaction(async (trx) => {
      await trx
        .update(usersTable)
        .set({ passwordHash, updatedAt: new Date() })
        .where(eq(usersTable.id, user.id));
      await revokeAllUserSessions(user.id, trx);
      if (DASHBOARD_ROLES.has(user.role)) await auditOfficePassword(trx, user.id, "signed_in");
    });
    await takeAccountOutOfDriverPool(user.id);
    res.json({ message: "Password changed. Please sign in again." });
  },
);

/* ------------------------------------------------------------------ */
/* Profile                                                             */
/* ------------------------------------------------------------------ */

router.get("/auth/profile", requireAuth, async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, authReq.user.id));

  if (!user) {
    res.status(404).json({ error: "Profile not found" });
    return;
  }

  const [[wallet], [subscription], [driverProfile]] = await Promise.all([
    db.select().from(fareWalletsTable).where(eq(fareWalletsTable.userId, user.id)),
    db
      .select()
      .from(subscriptionsTable)
      .where(eq(subscriptionsTable.userId, user.id))
      .orderBy(desc(subscriptionsTable.createdAt))
      .limit(1),
    user.role === "driver"
      ? db.select().from(driverProfilesTable).where(eq(driverProfilesTable.userId, user.id))
      : Promise.resolve([undefined]),
  ]);

  const callerApp = appFromRequest(req);
  if (callerApp && driverProfile) {
    const accountApp = appForServiceClass(
      (driverProfile.serviceClass ?? serviceClassForVehicleType(driverProfile.vehicleType)) as ServiceClass,
    );
    if (accountApp !== callerApp) {
      res.status(403).json(wrongAppBody(accountApp));
      return;
    }
  }

  res.json({ user: publicUser(user), wallet, subscription, driverProfile });
});

const UpdateProfileBody = z.object({
  fullName: z.string().trim().min(1).max(100).optional(),
  phone: phoneSchema.optional(),
  avatarUrl: z
    .string()
    .refine(
      validProfilePhoto,
      "Choose a JPEG profile photo up to 512 pixels and 130 KB.",
    )
    .optional(),
});

router.patch("/auth/profile", requireAuth, async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;
  const parsed = UpdateProfileBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }

  const patch: Record<string, unknown> = { ...parsed.data };
  if (parsed.data.avatarUrl === "") patch.avatarUrl = null;
  if (parsed.data.phone) patch.phone = normalisePhone(parsed.data.phone);

  const [user] = await db
    .update(usersTable)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(usersTable.id, authReq.user.id))
    .returning();

  res.json({ user: publicUser(user!) });
});

const DeleteAccountBody = z.object({
  password: z.string().min(1),
  reason: z.string().trim().max(500).optional(),
});

/**
 * Deactivation is recoverable by an administrator and preserves trip/audit
 * records. It immediately revokes every session and removes the account from
 * active service without destroying legally relevant operational history.
 */
router.post(
  "/auth/deactivate-account",
  requireAuth,
  sensitiveActionLimiter,
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const parsed = DeleteAccountBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
      return;
    }
    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, authReq.user.id));
    if (!user || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
      res.status(401).json({ error: "Password is incorrect" });
      return;
    }
    const [activeTrip] = await db
      .select({ id: tripsTable.id })
      .from(tripsTable)
      .where(
        and(
          or(eq(tripsTable.passengerId, user.id), eq(tripsTable.driverId, user.id)),
          inArray(tripsTable.status, ["requested", "matched", "accepted", "arrived", "in_progress"]),
        ),
      )
      .limit(1);
    if (activeTrip) {
      res.status(409).json({
        error: "Your account cannot be deactivated during an active trip. Cancel or complete it first.",
        activeTripId: activeTrip.id,
      });
      return;
    }
    const shiftEnded = await db.transaction(async (trx) => {
      // Driver lock before the users row, the same order as approval (rule 4).
      await withDriverLock(trx, user.id);
      await trx
        .update(usersTable)
        .set({ isActive: false, updatedAt: new Date() })
        .where(eq(usersTable.id, user.id));
      return endDriverShift(trx, user.id);
    });
    await revokeAllUserSessions(user.id);
    await afterDriverShiftEnded(user.id, shiftEnded);
    req.log.info({ userId: user.id, reason: parsed.data.reason }, "Account deactivated by owner");
    res.json({ message: "Your account has been deactivated." });
  },
);

/* ------------------------------------------------------------------ */
/* Admin                                                               */
/* ------------------------------------------------------------------ */

/** `?role=`: a list of one kind of account, so that an old office account is found among many newer passengers. */
export const ListUsersQuery = z.object({
  role: z.enum(["passenger", "driver_applicant", "driver", "admin", "superadmin", "developer", "municipal_admin"]).optional(),
});

router.get("/auth/users", requireAuth, requireRole("admin"), async (req, res): Promise<void> => {
  const authReq = req as AuthenticatedRequest;
  const query = ListUsersQuery.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ error: "There is no such role." });
    return;
  }
  const { role } = query.data;

  const { limit, offset } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });

  // Explicit column list so the password hash can never be included by
  // accident if the table gains columns later.
  const users = await db
    .select({
      id: usersTable.id,
      email: usersTable.email,
      phone: usersTable.phone,
      fullName: usersTable.fullName,
      role: usersTable.role,
      municipality: usersTable.municipality,
      avatarUrl: usersTable.avatarUrl,
      isActive: usersTable.isActive,
      // Part 13: the dashboard's "Wellness access" toggle (admin/superadmin rows).
      canViewWellness: usersTable.canViewWellness,
      lastLoginAt: usersTable.lastLoginAt,
      createdAt: usersTable.createdAt,
      updatedAt: usersTable.updatedAt,
    })
    .from(usersTable)
    .where(
      and(
        authReq.user.role === "admin" ? notInArray(usersTable.role, ["superadmin", "developer"]) : undefined,
        role ? eq(usersTable.role, role) : undefined,
      ),
    )
    .limit(limit)
    .offset(offset)
    .orderBy(desc(usersTable.createdAt), usersTable.id);

  res.json({ users, limit, offset });
});

export default router;
