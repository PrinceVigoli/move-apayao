import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

/**
 * Refresh-token grace against a real Postgres. Skipped unless
 * TEST_DATABASE_URL points at a disposable, migrated database.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { db, usersTable, refreshTokensTable } = await import("@workspace/db");
  const { eq, and, isNull, sql } = await import("drizzle-orm");
  const tokens = await import("./tokens");
  const [user] = await db
    .insert(usersTable)
    .values({ email: `grace-${randomUUID()}@example.test`, role: "driver" })
    .returning();
  const lookupUser = async (id: string) => (id === user!.id ? { ...user!, isActive: true } : undefined);
  const liveCount = async () =>
    (
      await db
        .select({ id: refreshTokensTable.id })
        .from(refreshTokensTable)
        .where(and(eq(refreshTokensTable.userId, user!.id), isNull(refreshTokensTable.revokedAt)))
    ).length;
  const backdateRevocation = (raw: string, ms: number) =>
    db
      .update(refreshTokensTable)
      .set({ revokedAt: sql`now() - make_interval(secs => ${ms / 1000})` })
      .where(eq(refreshTokensTable.tokenHash, tokens.hashToken(raw)));
  const cleanup = () => db.delete(usersTable).where(eq(usersTable.id, user!.id));
  return { tokens, user: user!, lookupUser, liveCount, backdateRevocation, cleanup };
}

test("a retry of a rotated token within the grace window reissues without signing out", { skip }, async () => {
  const t = await setup();
  try {
    const first = await t.tokens.issueSession(t.user);
    const lost = await t.tokens.rotateRefreshToken(first.refreshToken, t.lookupUser);
    // The response carrying `lost` never reached the phone; it retries with the old token.
    const retry = await t.tokens.rotateRefreshToken(first.refreshToken, t.lookupUser);
    assert.notEqual(retry.refreshToken, lost.refreshToken);
    assert.equal(await t.liveCount(), 1, "only the reissued token is live");
    // The reissued token keeps working.
    const next = await t.tokens.rotateRefreshToken(retry.refreshToken, t.lookupUser);
    assert.ok(next.refreshToken);
    assert.equal(await t.liveCount(), 1);
  } finally {
    await t.cleanup();
  }
});

test("two concurrent grace retries of one old token leave exactly one live token", { skip }, async () => {
  const t = await setup();
  try {
    const first = await t.tokens.issueSession(t.user);
    await t.tokens.rotateRefreshToken(first.refreshToken, t.lookupUser);
    const results = await Promise.allSettled([
      t.tokens.rotateRefreshToken(first.refreshToken, t.lookupUser),
      t.tokens.rotateRefreshToken(first.refreshToken, t.lookupUser),
    ]);
    // Serialised by the row lock: both succeed, the later one supersedes the earlier.
    assert.deepEqual(results.map((r) => r.status), ["fulfilled", "fulfilled"]);
    assert.equal(await t.liveCount(), 1);
  } finally {
    await t.cleanup();
  }
});

test("a retry after the grace window is a replay and revokes every session", { skip }, async () => {
  const t = await setup();
  try {
    const first = await t.tokens.issueSession(t.user);
    await t.tokens.rotateRefreshToken(first.refreshToken, t.lookupUser);
    await t.tokens.issueSession(t.user); // another device
    await t.backdateRevocation(first.refreshToken, t.tokens.REFRESH_GRACE_MS + 1_000);
    await assert.rejects(
      t.tokens.rotateRefreshToken(first.refreshToken, t.lookupUser),
      (err: unknown) => err instanceof t.tokens.RefreshTokenError && err.userId === t.user.id,
    );
    assert.equal(await t.liveCount(), 0);
  } finally {
    await t.cleanup();
  }
});

// Final review D-I1: a refresh that rotated the cookie while sign-out was in
// flight must not leave the rotated token live.
test("logout with a rotated-away token revokes its live successor, not other sessions", { skip }, async () => {
  const t = await setup();
  try {
    const signedOut = await t.tokens.issueSession(t.user);
    await t.tokens.issueSession(t.user); // another device
    const rotated = await t.tokens.rotateRefreshToken(signedOut.refreshToken, t.lookupUser);
    await t.tokens.rotateRefreshToken(rotated.refreshToken, t.lookupUser);
    assert.equal(await t.liveCount(), 2);
    assert.equal(await t.tokens.revokeRefreshToken(signedOut.refreshToken), t.user.id);
    assert.equal(await t.liveCount(), 1, "only the other device's session is live");
    assert.equal(await t.tokens.revokeRefreshToken(signedOut.refreshToken), null, "nothing left to revoke");
  } finally {
    await t.cleanup();
  }
});

test("logout with the current token revokes just that token", { skip }, async () => {
  const t = await setup();
  try {
    const mine = await t.tokens.issueSession(t.user);
    await t.tokens.issueSession(t.user);
    assert.equal(await t.tokens.revokeRefreshToken(mine.refreshToken), t.user.id);
    assert.equal(await t.liveCount(), 1);
  } finally {
    await t.cleanup();
  }
});

test("an old token presented after its successor was used is a replay, even within the window", { skip }, async () => {
  const t = await setup();
  try {
    const first = await t.tokens.issueSession(t.user);
    const second = await t.tokens.rotateRefreshToken(first.refreshToken, t.lookupUser);
    await t.tokens.rotateRefreshToken(second.refreshToken, t.lookupUser);
    await assert.rejects(
      t.tokens.rotateRefreshToken(first.refreshToken, t.lookupUser),
      (err: unknown) => err instanceof t.tokens.RefreshTokenError && err.userId === t.user.id,
    );
    assert.equal(await t.liveCount(), 0);
  } finally {
    await t.cleanup();
  }
});
