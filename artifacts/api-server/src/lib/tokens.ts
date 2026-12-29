import { createHash, randomBytes } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { db, refreshTokensTable, usersTable } from "@workspace/db";
import { logger } from "./logger";

/**
 * Token issuing and verification.
 *
 * Two-token scheme:
 *  - ACCESS token: a short-lived signed JWT. Sent on every API call. Verified
 *    locally with no database hit, so authentication stays cheap.
 *  - REFRESH token: a long-lived random string, stored only as a SHA-256 hash.
 *    Exchanged for a new access token, and ROTATED on every use.
 *
 * Rotation matters: because each refresh token can only be redeemed once, a
 * stolen token is detectable. If a token that was exchanged already comes
 * again, that means two parties hold it — the legitimate client and an
 * attacker — so every session for that user is killed rather than guessing
 * which one is genuine. Two exceptions (see classifyRefresh): a retry within
 * the grace window whose successor is still unused is a lost response, not
 * theft; and a token that was ended on purpose (a sign-out, a new password, a
 * switched-off account) signs out only the device that sent it.
 */

const ACCESS_TOKEN_TTL_SECONDS = 15 * 60; // 15 minutes
const REFRESH_TOKEN_TTL_DAYS = 30;
const REFRESH_TOKEN_BYTES = 32;

function getSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    // Refusing to boot with a weak secret is deliberate. A silently-defaulted
    // signing key would let anyone who reads this source forge admin tokens.
    throw new Error(
      "JWT_SECRET must be set to a random string of at least 32 characters. " +
        "Generate one with:  node -e \"console.log(require('crypto').randomBytes(48).toString('base64url'))\"",
    );
  }
  return new TextEncoder().encode(secret);
}

const ISSUER = "move-apayao";

export interface AccessTokenClaims {
  sub: string;
  email: string;
  role: string;
}

export async function signAccessToken(claims: AccessTokenClaims): Promise<string> {
  return new SignJWT({ email: claims.email, role: claims.role })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(claims.sub)
    .setIssuer(ISSUER)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
    .sign(getSecret());
}

export async function verifyAccessToken(token: string): Promise<AccessTokenClaims> {
  const { payload } = await jwtVerify(token, getSecret(), { issuer: ISSUER });
  if (
    typeof payload.sub !== "string" ||
    typeof payload.email !== "string" ||
    typeof payload.role !== "string"
  ) {
    throw new Error("Malformed token payload");
  }
  return { sub: payload.sub, email: payload.email, role: payload.role };
}

export async function signTrackingTicket(userId: string, tripId: number): Promise<string> {
  return new SignJWT({ type: "tracking", tripId })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setAudience("trip-tracking")
    .setIssuedAt()
    .setExpirationTime("2m")
    .sign(getSecret());
}

export async function verifyTrackingTicket(
  token: string,
): Promise<{ userId: string; tripId: number }> {
  const { payload } = await jwtVerify(token, getSecret(), {
    issuer: ISSUER,
    audience: "trip-tracking",
  });
  if (
    payload.type !== "tracking" ||
    typeof payload.sub !== "string" ||
    typeof payload.tripId !== "number"
  ) {
    throw new Error("Malformed tracking ticket");
  }
  return { userId: payload.sub, tripId: payload.tripId };
}

/**
 * Two-minute ticket for one trip's chat stream (Part 26). Its own audience,
 * type and scope claim, so a tracking ticket can never open a chat and a chat
 * ticket can never open tracking.
 */
export async function signChatTicket(userId: string, tripId: number): Promise<string> {
  return new SignJWT({ type: "chat", scope: "chat", tripId })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setAudience("trip-chat")
    .setIssuedAt()
    .setExpirationTime("2m")
    .sign(getSecret());
}

export async function verifyChatTicket(token: string): Promise<{ userId: string; tripId: number }> {
  const { payload } = await jwtVerify(token, getSecret(), {
    issuer: ISSUER,
    audience: "trip-chat",
  });
  if (
    payload.type !== "chat" ||
    payload.scope !== "chat" ||
    typeof payload.sub !== "string" ||
    typeof payload.tripId !== "number"
  ) {
    throw new Error("Malformed chat ticket");
  }
  return { userId: payload.sub, tripId: payload.tripId };
}

/** Two-minute ticket for the e-jeep live stream (EventSource can't send headers). */
export async function signFixedLoopTicket(userId: string): Promise<string> {
  return new SignJWT({ type: "fixed-loop-live" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setAudience("fixed-loop-live")
    .setIssuedAt()
    .setExpirationTime("2m")
    .sign(getSecret());
}

export async function verifyFixedLoopTicket(token: string): Promise<{ userId: string }> {
  const { payload } = await jwtVerify(token, getSecret(), {
    issuer: ISSUER,
    audience: "fixed-loop-live",
  });
  if (payload.type !== "fixed-loop-live" || typeof payload.sub !== "string") {
    throw new Error("Malformed fixed-loop ticket");
  }
  return { userId: payload.sub };
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface IssuedSession {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

/** Creates a refresh token row and returns the raw (unhashed) token. */
async function createRefreshToken(userId: string, userAgent?: string): Promise<string> {
  const raw = randomBytes(REFRESH_TOKEN_BYTES).toString("base64url");
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
  await db.insert(refreshTokensTable).values({
    userId,
    tokenHash: hashToken(raw),
    expiresAt,
    userAgent: userAgent?.slice(0, 200),
  });
  return raw;
}

export async function issueSession(
  user: { id: string; email: string; role: string },
  userAgent?: string,
): Promise<IssuedSession> {
  const [accessToken, refreshToken] = await Promise.all([
    signAccessToken({ sub: user.id, email: user.email, role: user.role }),
    createRefreshToken(user.id, userAgent),
  ]);
  return { accessToken, refreshToken, expiresIn: ACCESS_TOKEN_TTL_SECONDS };
}

/**
 * How long after a rotation the OLD token may be presented again and still be
 * treated as a lost-response retry rather than theft. A phone in a dead zone
 * often sends /auth/refresh, the server rotates and commits, and the response
 * never arrives; the phone then retries with the token it still holds, and
 * that arrives only when it has signal again. On a road in the mountains this
 * takes long: with one minute the driver was signed out in the middle of a
 * shift, and passengers lost the vehicle.
 *
 * A thief with an old token does not stay: the token the phone got works no
 * more then, so its next renewal, within 15 minutes of use, counts as a
 * replay and ends every session.
 */
export const REFRESH_GRACE_MS = 3_600_000;
/**
 * For office accounts. They can do much more, so it is shorter. But the line
 * of an office breaks for minutes too, and an office that is signed out does
 * not ring for an SOS. A thief does not stay here either, as said above.
 */
export const STAFF_REFRESH_GRACE_MS = 600_000;
/** The admin page keeps its refresh token in this cookie; the apps send theirs in the body. */
export const STAFF_REFRESH_COOKIE = "moveapayao_staff_refresh";

const PHONE_APP_ROLES = new Set(["passenger", "driver_applicant", "driver"]);

/** The grace window of an account; the short one when the account is not known. */
export const refreshGraceMs = (role: string | undefined): number =>
  role !== undefined && PHONE_APP_ROLES.has(role) ? REFRESH_GRACE_MS : STAFF_REFRESH_GRACE_MS;

export type RefreshClassification = "rotate" | "grace_reissue" | "replay" | "ended";

/** Stands in `replaced_by` of a token that a retry has pushed aside, in place of a token. */
const SUPERSEDED = "superseded";

/**
 * What presenting this refresh token means:
 *  - rotate: it is unused; exchange it as normal.
 *  - grace_reissue: it was rotated (it has a successor) at most `graceMs` ago,
 *    so this is a retry after a lost response. Revoke the successor and issue
 *    a fresh pair; no one is signed out or taken off shift.
 *  - replay: rotated longer ago, or pushed aside by a retry. Treated as theft:
 *    every session is revoked.
 *  - ended: revoked without a successor (sign-out, new password, switched off,
 *    or a theft before). Over for this device and no reason to throw out the
 *    others: a phone at home would sign out the office computer again and
 *    again, and an office that is signed out does not ring for an SOS.
 * The window is symmetric: a revocation stamped slightly in the future
 * (another instance's clock) counts as within it, but one more than
 * `graceMs` ahead does not, so clock skew can never grant unbounded grace.
 */
export function classifyRefresh(
  token: { revokedAt: Date | null; replacedBy: string | null },
  now: Date,
  graceMs: number,
): RefreshClassification {
  if (!token.revokedAt) return "rotate";
  if (!token.replacedBy) return "ended";
  if (token.replacedBy === SUPERSEDED) return "replay";
  return Math.abs(now.getTime() - token.revokedAt.getTime()) <= graceMs ? "grace_reissue" : "replay";
}

export class RefreshTokenError extends Error {
  constructor(message: string, readonly userId?: string) {
    super(message);
    this.name = "RefreshTokenError";
  }
}

/**
 * Exchanges a refresh token for a fresh session, rotating the token.
 * `lookupUser` has to ask through `on`, the connection of this renewal: with a
 * second one, ten renewals at the same moment would leave none for anybody else.
 * Throws RefreshTokenError when the token is unknown, expired or replayed.
 */
export async function rotateRefreshToken(
  rawToken: string,
  lookupUser: (
    userId: string,
    on: Pick<typeof db, "select">,
  ) => Promise<{ id: string; email: string; role: string; isActive: boolean } | undefined>,
  userAgent?: string,
  ip?: string,
): Promise<IssuedSession> {
  const tokenHash = hashToken(rawToken);

  const result = await db.transaction(async (trx) => {
    // The account is locked before its session, as where all sessions of an
    // account are ended. The new token needs the account too (the database
    // looks whether it was deleted), so in the other order the two could deadlock.
    await trx
      .select({ id: usersTable.id })
      .from(usersTable)
      .innerJoin(refreshTokensTable, eq(refreshTokensTable.userId, usersTable.id))
      .where(eq(refreshTokensTable.tokenHash, tokenHash))
      .for("share", { of: usersTable });

    // Only one concurrent redeemer can observe the token as active. Later
    // requests wait for this lock and then see the committed revocation.
    const [row] = await trx
      .select()
      .from(refreshTokensTable)
      .where(eq(refreshTokensTable.tokenHash, tokenHash))
      .for("update");

    if (!row) return { kind: "invalid" as const };

    // Return instead of throwing so the revocation commits with the
    // transaction; throwing here would roll it back.
    const revokeEverySession = async () => {
      await trx
        .update(refreshTokensTable)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshTokensTable.userId, row.userId), isNull(refreshTokensTable.revokedAt)));
      return { kind: "replayed" as const, userId: row.userId };
    };

    const user = await lookupUser(row.userId, trx);
    const meaning = (token: typeof row) => classifyRefresh(token, new Date(), refreshGraceMs(user?.role));
    const classification = meaning(row);
    if (classification === "ended") return { kind: "invalid" as const };
    if (row.replacedBy) {
      // The answer with the next token was lost, and then this session was
      // ended on purpose: the device can only come with the token before.
      const [next] = await trx.select().from(refreshTokensTable).where(eq(refreshTokensTable.tokenHash, row.replacedBy));
      if (next && meaning(next) === "ended") return { kind: "invalid" as const };
    }
    if (classification === "replay") return revokeEverySession();

    if (row.expiresAt.getTime() < Date.now()) return { kind: "expired" as const };

    if (!user || !user.isActive) return { kind: "inactive" as const };

    if (classification === "grace_reissue") {
      // The successor must still be unused. If the phone already redeemed it,
      // the response was not lost and this old token is a genuine replay.
      // Concurrent retries of the same old token are serialised by the row
      // lock above: each one revokes the successor the previous one minted
      // and repoints replacedBy, so at most one successor is ever live, and
      // the window still closes at its time after the original rotation.
      const [superseded] = await trx
        .update(refreshTokensTable)
        .set({ revokedAt: new Date(), replacedBy: SUPERSEDED })
        .where(
          and(
            eq(refreshTokensTable.tokenHash, row.replacedBy!),
            eq(refreshTokensTable.userId, row.userId),
            isNull(refreshTokensTable.revokedAt),
          ),
        )
        .returning({ id: refreshTokensTable.id });
      if (!superseded) return revokeEverySession();
    }

    const newRaw = randomBytes(REFRESH_TOKEN_BYTES).toString("base64url");
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
    await trx.insert(refreshTokensTable).values({
      userId: user.id,
      tokenHash: hashToken(newRaw),
      expiresAt,
      userAgent: userAgent?.slice(0, 200),
    });

    if (classification === "grace_reissue") {
      // Keep the original revokedAt so the grace window is not extended.
      await trx
        .update(refreshTokensTable)
        .set({ replacedBy: hashToken(newRaw) })
        .where(eq(refreshTokensTable.id, row.id));
      return { kind: "reissued" as const, user, newRaw, tokenRowId: row.id, previousUserAgent: row.userAgent };
    }

    const [claimed] = await trx
      .update(refreshTokensTable)
      .set({ revokedAt: new Date(), replacedBy: hashToken(newRaw) })
      .where(and(eq(refreshTokensTable.id, row.id), isNull(refreshTokensTable.revokedAt)))
      .returning({ id: refreshTokensTable.id });
    if (!claimed) return { kind: "invalid" as const };

    return { kind: "rotated" as const, user, newRaw };
  });

  if (result.kind === "replayed") {
    logger.warn({ userId: result.userId }, "Refresh token replay detected; revoking all sessions");
    throw new RefreshTokenError("Refresh token already used", result.userId);
  }
  if (result.kind === "reissued") {
    // Not a sign-out: the driver stays on shift and keeps their other sessions.
    // Warn level: benign for a lost response, but it is also what a thief
    // using a freshly rotated token looks like. No token values are logged.
    logger.warn(
      {
        userId: result.user.id,
        tokenRowId: result.tokenRowId,
        previousUserAgent: result.previousUserAgent,
        userAgent: userAgent?.slice(0, 200),
        ip,
      },
      "Refresh token retried within the grace window; reissued",
    );
  }
  if (result.kind !== "rotated" && result.kind !== "reissued") {
    throw new RefreshTokenError(
      result.kind === "expired" ? "Refresh token expired" : "Invalid refresh token",
    );
  }

  const accessToken = await signAccessToken({
    sub: result.user.id,
    email: result.user.email,
    role: result.user.role,
  });

  return { accessToken, refreshToken: result.newRaw, expiresIn: ACCESS_TOKEN_TTL_SECONDS };
}

export interface TokenOwner {
  userId: string;
  /** When the app was given this token. */
  createdAt: Date;
}

/**
 * Signs out this token's session (revokeRefreshToken) and says whose it is,
 * also when it was signed out before; null for an unknown token. The lock is
 * kept until it is revoked: a refresh that came before is waited for, and one
 * that comes behind finds the token signed out.
 */
export async function signOutToken(rawToken: string): Promise<TokenOwner | null> {
  return db.transaction(async (trx) => {
    const [row] = await trx
      .select({ userId: refreshTokensTable.userId, createdAt: refreshTokensTable.createdAt })
      .from(refreshTokensTable)
      .where(eq(refreshTokensTable.tokenHash, hashToken(rawToken)))
      .for("update");
    if (!row) return null;
    await revokeRefreshToken(rawToken, trx);
    return row;
  });
}

/** An app in use gets a new token at least this often (the access token's life, and a minute for a slow network). */
const SESSION_IN_USE_MS = (ACCESS_TOKEN_TTL_SECONDS + 60) * 1000;

/**
 * Whether the user has another session after this one was signed out: they
 * signed in again later, or they are using a second phone now. A token that is
 * merely not revoked says little: an app that was removed from an old phone
 * leaves one behind for 30 days.
 */
export async function hasOtherSessionInUse(signedOut: TokenOwner): Promise<boolean> {
  const now = Date.now();
  const since = new Date(Math.min(signedOut.createdAt.getTime(), now - SESSION_IN_USE_MS));
  const [other] = await db
    .select({ id: refreshTokensTable.id })
    .from(refreshTokensTable)
    .where(
      and(
        eq(refreshTokensTable.userId, signedOut.userId),
        isNull(refreshTokensTable.revokedAt),
        gt(refreshTokensTable.expiresAt, new Date(now)),
        gt(refreshTokensTable.createdAt, since),
      ),
    )
    .limit(1);
  return other !== undefined;
}

/** Rotations followed from a signed-out token; a real chain is far shorter. */
export const LOGOUT_FAMILY_MAX_HOPS = 1000;

/**
 * Signs out the session this token belongs to: the token itself and every
 * token rotated from it (its family, followed through `replaced_by`), so a
 * refresh that rotated the cookie while sign-out was in flight is revoked too
 * (final review D-I1). Other sessions of the user (other devices) are kept.
 * Returns the user id when anything was revoked, else null.
 */
export async function revokeRefreshToken(rawToken: string, on: Pick<typeof db, "execute"> = db): Promise<string | null> {
  const { rows } = await on.execute<{ user_id: string }>(sql`
    with recursive family as (
      select id, user_id, replaced_by, 0 as hops
        from refresh_tokens
       where token_hash = ${hashToken(rawToken)}
      union all
      select r.id, r.user_id, r.replaced_by, f.hops + 1
        from refresh_tokens r
        join family f on r.token_hash = f.replaced_by and r.user_id = f.user_id
       where f.hops < ${LOGOUT_FAMILY_MAX_HOPS}
    )
    update refresh_tokens t
       set revoked_at = now()
      from family f
     where t.id = f.id and t.revoked_at is null
    returning t.user_id`);
  return rows[0]?.user_id ?? null;
}

export async function revokeAllUserSessions(userId: string, on: Pick<typeof db, "update"> = db): Promise<void> {
  await on
    .update(refreshTokensTable)
    .set({ revokedAt: new Date() })
    .where(and(eq(refreshTokensTable.userId, userId), isNull(refreshTokensTable.revokedAt)));
}

/** Housekeeping: drop refresh tokens that expired over a week ago. */
export async function purgeExpiredRefreshTokens(): Promise<number> {
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const deleted = await db
    .delete(refreshTokensTable)
    .where(lt(refreshTokensTable.expiresAt, cutoff))
    .returning({ id: refreshTokensTable.id });
  return deleted.length;
}

export { hashToken };
