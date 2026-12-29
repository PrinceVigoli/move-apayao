import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { readFileSync } from "node:fs";
import { getTableColumns } from "drizzle-orm";
import { db, refreshTokensTable } from "@workspace/db";
import { logger } from "./logger";
import { REFRESH_GRACE_MS, RefreshTokenError, STAFF_REFRESH_GRACE_MS, classifyRefresh, refreshGraceMs, rotateRefreshToken } from "./tokens";

// Final review D-I1 (the DB behaviour is in tokens.db.test.ts): logout
// follows the rotation chain so a token rotated mid-sign-out is revoked too,
// scoped to the same user.
test("revokeRefreshToken revokes the token's rotation family", () => {
  const src = readFileSync(new URL("./tokens.ts", import.meta.url), "utf8");
  const fn = src.slice(src.indexOf("export async function revokeRefreshToken"), src.indexOf("export async function revokeAllUserSessions"));
  assert.match(fn, /with recursive family/);
  assert.match(fn, /r\.token_hash = f\.replaced_by and r\.user_id = f\.user_id/);
  assert.match(fn, /t\.revoked_at is null/);
});

// Without a database; that nothing gets stuck is in routes/admin-users.db.test.ts.
test("a renewal locks the account before its session, as whoever ends all sessions of an account does", async (t) => {
  const locks: string[] = [];
  const connection = {
    query: async ({ text }: { text: string }) => {
      const [, table, lock] = /from "(\w+)".* (for .+)$/.exec(text) ?? [];
      if (lock) locks.push(`${table} ${lock}`);
      return { rows: [] };
    },
    release() {},
  };
  t.mock.method((db as unknown as { $client: { connect: () => unknown } }).$client, "connect", async () => connection);
  await assert.rejects(rotateRefreshToken("a token that nobody has", async () => undefined), RefreshTokenError);
  assert.deepEqual(locks, ['users for share of "users"', "refresh_tokens for update"]);
});

const now = new Date("2026-12-15T08:00:00.000Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const DAY = 24 * 60 * 60_000;

test("a phone may ask again for an hour, an office account for ten minutes", () => {
  // A road without signal can take long, and the line of an office breaks for minutes; office accounts can do much more.
  assert.equal(REFRESH_GRACE_MS, 60 * 60_000);
  assert.equal(STAFF_REFRESH_GRACE_MS, 10 * 60_000);
  for (const role of ["passenger", "driver_applicant", "driver"]) assert.equal(refreshGraceMs(role), REFRESH_GRACE_MS, role);
  for (const role of ["admin", "superadmin", "municipal_admin", "developer", "someone new", undefined]) {
    assert.equal(refreshGraceMs(role), STAFF_REFRESH_GRACE_MS, role);
  }
});

test("an unused refresh token is rotated", () => {
  assert.equal(classifyRefresh({ revokedAt: null, replacedBy: null }, now, 60_000), "rotate");
});

for (const grace of [REFRESH_GRACE_MS, STAFF_REFRESH_GRACE_MS]) {
  test(`a rotated token presented again within ${grace / 1000} s is a lost-response retry, later it is a replay`, () => {
    assert.equal(classifyRefresh({ revokedAt: ago(1_000), replacedBy: "next" }, now, grace), "grace_reissue");
    assert.equal(classifyRefresh({ revokedAt: ago(grace), replacedBy: "next" }, now, grace), "grace_reissue");
    assert.equal(classifyRefresh({ revokedAt: ago(grace + 1), replacedBy: "next" }, now, grace), "replay");
    assert.equal(classifyRefresh({ revokedAt: ago(DAY), replacedBy: "next" }, now, grace), "replay");
  });

  test(`a revocation stamped in the future (clock skew) does not give more than ${grace / 1000} s`, () => {
    // Another API instance's clock may be slightly ahead.
    assert.equal(classifyRefresh({ revokedAt: ago(-500), replacedBy: "next" }, now, grace), "grace_reissue");
    assert.equal(classifyRefresh({ revokedAt: ago(-grace), replacedBy: "next" }, now, grace), "grace_reissue");
    assert.equal(classifyRefresh({ revokedAt: ago(-grace - 1), replacedBy: "next" }, now, grace), "replay");
    assert.equal(classifyRefresh({ revokedAt: ago(-DAY), replacedBy: "next" }, now, grace), "replay");
  });

  test(`a token revoked without a successor (sign-out, new password, switched off) is over and no theft (${grace / 1000} s)`, () => {
    for (const age of [1_000, grace + 1, DAY]) assert.equal(classifyRefresh({ revokedAt: ago(age), replacedBy: null }, now, grace), "ended");
  });

  test(`a token that a retry has pushed aside is a replay: either the phone or a thief has the other one (${grace / 1000} s)`, () => {
    for (const age of [1_000, DAY]) assert.equal(classifyRefresh({ revokedAt: ago(age), replacedBy: "superseded" }, now, grace), "replay");
  });
}

type Session = { revokedAt: Date | null; replacedBy: string | null };
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

/** A device comes with this token. `next` is the one that took its place. What happens to the account? */
async function present(t: TestContext, token: Session, next?: Session) {
  const line = (session: Session) =>
    Object.keys(getTableColumns(refreshTokensTable)).map((column) => ({ id: "s-1", userId: "p-1", expiresAt: new Date(Date.now() + DAY), ...session } as Record<string, unknown>)[column] ?? null);
  const written: unknown[][] = [];
  const connection = {
    query: async ({ text }: { text: string }, values: unknown[] = []) => {
      if (/^(update|insert into) "refresh_tokens"/.test(text)) written.push([text.split(" ")[0], ...values.filter((value) => typeof value === "string")]);
      if (/^select .* from "refresh_tokens"/.test(text)) return { rows: / for update/.test(text) ? [line(token)] : next ? [line(next)] : [] };
      return { rows: /^update .* returning/.test(text) ? [["s-2"]] : [] };
    },
    release() {},
  };
  t.mock.method((db as unknown as { $client: { connect: () => unknown } }).$client, "connect", async () => connection);
  t.mock.method(logger, "warn", () => {});
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const person = { id: "p-1", email: "rosa@example.com", role: "admin", isActive: true };
  const end = await rotateRefreshToken("the token", async () => person).then(() => "signed in", (err: RefreshTokenError) => (err.userId ? "everybody out" : "only this device out"));
  return { end, written };
}

test("a phone at home comes with a session from before the new password: it is out, and the office stays signed in and rings", async (t) => {
  const ended = await present(t, { revokedAt: minutesAgo(3 * 24 * 60), replacedBy: null });
  assert.deepEqual(ended, { end: "only this device out", written: [] });
  // Its last answer had been lost, so it comes with the token before.
  for (const lostAt of [5, 24 * 60]) {
    const lost = await present(t, { revokedAt: minutesAgo(lostAt), replacedBy: "next" }, { revokedAt: minutesAgo(4), replacedBy: null });
    assert.deepEqual(lost, { end: "only this device out", written: [] }, `lost ${lostAt} minutes ago`);
  }
});

test("a token that somebody else has already used ends every session, as before", async (t) => {
  const used = await present(t, { revokedAt: minutesAgo(24 * 60), replacedBy: "next" }, { revokedAt: minutesAgo(20), replacedBy: "after that" });
  assert.equal(used.end, "everybody out");
  const live = await present(t, { revokedAt: minutesAgo(24 * 60), replacedBy: "next" }, { revokedAt: null, replacedBy: null });
  assert.equal(live.end, "everybody out");
  const aside = await present(t, { revokedAt: minutesAgo(1), replacedBy: "superseded" });
  assert.equal(aside.end, "everybody out");
  assert.equal(aside.written.length, 1);
});

test("a retry after a lost answer marks the token that nobody got, so that it is not taken for one that was ended on purpose", async (t) => {
  const retry = await present(t, { revokedAt: minutesAgo(2), replacedBy: "next" }, { revokedAt: null, replacedBy: null });
  assert.equal(retry.end, "signed in");
  assert.equal(retry.written[0]![0], "update");
  assert.ok(retry.written[0]!.includes("superseded"), String(retry.written[0]));
});
