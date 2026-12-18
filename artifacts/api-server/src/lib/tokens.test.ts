import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { REFRESH_GRACE_MS, classifyRefresh } from "./tokens";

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

const now = new Date("2026-12-15T08:00:00.000Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

test("an unused refresh token is rotated", () => {
  assert.equal(classifyRefresh({ revokedAt: null, replacedBy: null }, now), "rotate");
});

test("a rotated token presented again within the grace window is a lost-response retry", () => {
  assert.equal(REFRESH_GRACE_MS, 60_000);
  assert.equal(classifyRefresh({ revokedAt: ago(1_000), replacedBy: "next" }, now), "grace_reissue");
  assert.equal(classifyRefresh({ revokedAt: ago(60_000), replacedBy: "next" }, now), "grace_reissue");
  // Another API instance's clock may be slightly ahead.
  assert.equal(classifyRefresh({ revokedAt: new Date(now.getTime() + 500), replacedBy: "next" }, now), "grace_reissue");
});

test("a rotated token presented after the grace window is a replay", () => {
  assert.equal(classifyRefresh({ revokedAt: ago(60_001), replacedBy: "next" }, now), "replay");
  assert.equal(classifyRefresh({ revokedAt: ago(24 * 60 * 60_000), replacedBy: "next" }, now), "replay");
});

test("a revocation stamped far in the future (clock skew) does not give unbounded grace", () => {
  const ahead = (ms: number) => new Date(now.getTime() + ms);
  assert.equal(classifyRefresh({ revokedAt: ahead(60_000), replacedBy: "next" }, now), "grace_reissue");
  assert.equal(classifyRefresh({ revokedAt: ahead(60_001), replacedBy: "next" }, now), "replay");
  assert.equal(classifyRefresh({ revokedAt: ahead(24 * 60 * 60_000), replacedBy: "next" }, now), "replay");
});

test("a token revoked without a successor (sign-out, revoke-all) is always a replay", () => {
  assert.equal(classifyRefresh({ revokedAt: ago(1_000), replacedBy: null }, now), "replay");
});

test("the grace window is configurable", () => {
  assert.equal(classifyRefresh({ revokedAt: ago(5_000), replacedBy: "next" }, now, 10_000), "grace_reissue");
  assert.equal(classifyRefresh({ revokedAt: ago(5_000), replacedBy: "next" }, now, 1_000), "replay");
});
