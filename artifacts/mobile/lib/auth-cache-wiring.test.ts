import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Final review C minors 5 and 6. Source checks: the screens need React
// Native, which these node tests cannot load.
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("no previous user's cache survives a no-session cold start, a sign-in or a sign-up", () => {
  const auth = read("../contexts/AuthContext.tsx");
  assert.match(auth, /\} else \{[^}]*queryClient\.clear\(\);\s*void clearPersistedCache\(\)/);
  assert.match(auth, /queryClient\.clear\(\);\s*await clearPersistedCache\(\)[^;]*;\s*setUser\(u\);[\s\S]*apiSignUp[\s\S]*queryClient\.clear\(\);\s*await clearPersistedCache\(\)[^;]*;\s*setUser\(u\);/);
});

test("opening the app with no signal keeps the passenger signed in", () => {
  const auth = read("../contexts/AuthContext.tsx");
  assert.match(auth, /const signedIn = await startSession\(\{ load: loadStoredSession, refresh: getAccessToken, hasSession \}\);/);
  assert.doesNotMatch(auth, /setAuthed\(!!token\)/);
});

test("Book stays disabled while the location reloads, unless the pickup was set by hand", () => {
  assert.match(
    read("../components/OnDemandBookingScreen.tsx"),
    /disabled=\{!bothSet \|\| estimatedFare == null \|\| \(locLoading && pickupOrigin !== "manual"\)\}/,
  );
});
