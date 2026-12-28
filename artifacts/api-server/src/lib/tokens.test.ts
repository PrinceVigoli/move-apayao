import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { db } from "@workspace/db";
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

  test(`a token revoked without a successor (sign-out, revoke-all) is always a replay (${grace / 1000} s)`, () => {
    assert.equal(classifyRefresh({ revokedAt: ago(1_000), replacedBy: null }, now, grace), "replay");
  });
}
