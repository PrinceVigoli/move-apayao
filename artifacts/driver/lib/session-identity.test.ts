import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { jwtStringClaim, restoredSessionIdentity } from "./session-identity";

function jwt(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "HS256" })}.${b64(payload)}.sig`;
}

test("jwtStringClaim reads string claims and ignores junk", () => {
  const token = jwt({ sub: "u1", role: "driver", n: 5 });
  assert.equal(jwtStringClaim(token, "sub"), "u1");
  assert.equal(jwtStringClaim(token, "role"), "driver");
  assert.equal(jwtStringClaim(token, "n"), null);
  assert.equal(jwtStringClaim("not-a-jwt", "sub"), null);
  assert.equal(jwtStringClaim(null, "sub"), null);
});

// Final review B-I2.
test("restoredSessionIdentity: stored id and role, offline", () => {
  assert.deepEqual(restoredSessionIdentity({ storedId: "u1", storedRole: "driver", accessToken: null }), { id: "u1", role: "driver" });
});

test("restoredSessionIdentity: an older build's session gets its role from the token", () => {
  assert.deepEqual(
    restoredSessionIdentity({ storedId: "u1", storedRole: null, accessToken: jwt({ sub: "u1", role: "driver" }) }),
    { id: "u1", role: "driver" },
  );
  // A token for another account never lends its role.
  assert.equal(restoredSessionIdentity({ storedId: "u1", storedRole: null, accessToken: jwt({ sub: "u2", role: "driver" }) }), null);
  // Nothing known: no identity (the old behaviour).
  assert.equal(restoredSessionIdentity({ storedId: null, storedRole: null, accessToken: null }), null);
  assert.equal(restoredSessionIdentity({ storedId: "u1", storedRole: null, accessToken: null }), null);
});

test("wiring: the restore sets the user; session loss clears it; the role is stored and removed with the session", () => {
  const auth = readFileSync(new URL("../contexts/AuthContext.tsx", import.meta.url), "utf8");
  assert.match(auth, /getSessionIdentity\(\)/);
  assert.match(auth, /setUser\(\(cur\) => cur \?\? identity\)/);
  assert.match(auth, /if \(!signedIn\) \{[\s\S]{0,200}setUser\(null\)/);
  const session = readFileSync(new URL("./session.ts", import.meta.url), "utf8");
  assert.match(session, /AsyncStorage\.setItem\(SESSION_ROLE_KEY, role\)/);
  assert.match(session, /multiRemove\(\[[\s\S]{0,120}SESSION_ROLE_KEY/);
});
