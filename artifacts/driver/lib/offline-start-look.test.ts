import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { restoredSessionIdentity } from "./session-identity";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const base = { storedId: "u1", storedRole: "driver", accessToken: null };

test("a start without signal knows the first letter of the driver's name", () => {
  assert.deepEqual(restoredSessionIdentity({ ...base, storedInitial: "A" }), { id: "u1", role: "driver", initial: "A" });
  // A session from an older build has none: the person icon, as before.
  assert.deepEqual(restoredSessionIdentity({ ...base, storedInitial: null }), { id: "u1", role: "driver" });
  // Without the saved account nobody can say whose letter it is.
  const token = `x.${Buffer.from(JSON.stringify({ sub: "u2", role: "driver" })).toString("base64url")}.x`;
  assert.deepEqual(restoredSessionIdentity({ storedId: null, storedRole: null, accessToken: token, storedInitial: "A" }), {
    id: "u2",
    role: "driver",
  });
});

test("only the letter is saved, for the signed-in account, and it goes with the session", () => {
  const session = read("./session.ts");
  const keep = session.slice(session.indexOf("export async function keepSessionInitial"));
  assert.match(keep.slice(0, keep.indexOf("\n}\n")), /if \(\(await getSessionUserId\(\)\) !== userId\) return;/);
  assert.match(session, /multiRemove\(\[[^\]]*SESSION_INITIAL_KEY[^\]]*\]\)/);
  // Another account that signs in never gets the letter of the one before.
  assert.match(session, /if \(s\.user\) await keepSessionInitial\(s\.user\.id, driverGreeting\(s\.user\.fullName\)\.initial\);/);
  assert.doesNotMatch(session, /setItem\([^)]*fullName/);
  // A new name in the profile changes the letter.
  assert.match(read("../contexts/DriverGateContext.tsx"), /keepSessionInitial\(accountId, driverGreeting\(accountName\)\.initial\)/);
});

test("the round profile button uses the saved letter until the profile is there", () => {
  for (const file of ["../app/(tabs)/index.tsx", "../components/EtrikeRoutePanel.tsx", "../components/FixedLoopOperatorPanel.tsx"]) {
    assert.match(read(file), /avatarInitials=\{driverGreeting\([^)]*\)\.initial \?\? account\?\.initial \?\? ""\}/, file);
  }
});

test("the Profile page shows that letter too, and no name that could be another account's", () => {
  const profile = read("../app/(tabs)/profile.tsx");
  assert.match(profile, /const \{ signOut, user: account \} = useAuth\(\);/);
  assert.match(profile, /const initial = driverGreeting\(user\?\.fullName\)\.initial \?\? account\?\.initial;/);
  // Without a letter: the person icon, as on Home.
  assert.match(profile, /\{initial \? \(\s*<Text style=\{\[styles\.avatarText, [^\n]*\{initial\}<\/Text>\s*\) : \(\s*<Feather name="user"/);
  assert.match(profile, /\{user\?\.fullName \|\| "Your profile"\}/);
  assert.doesNotMatch(profile, /"D"|"Driver"/);
});

test("the first tab is called Route when the phone has this driver's e-trike route", () => {
  const tabs = read("../app/(tabs)/_layout.tsx");
  assert.match(tabs, /const savedRoute = useSavedEtrikeRoute\(useAuth\(\)\.user\?\.id\);/);
  // The profile, once it is there, decides.
  assert.match(tabs, /const mode = useDriverGate\(\)\.mode \?\? \(savedRoute \? "etrike" : null\);/);
});
