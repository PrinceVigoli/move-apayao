import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { requestPasswordReset, requestRefresh, RESET_FAILED_MESSAGE, START_WAIT_MS, startSession } from "./session-core";

const answer = (status: number, body: unknown) =>
  (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })) as typeof fetch;
const throws = (async () => {
  throw new TypeError("Network request failed");
}) as unknown as typeof fetch;
const session = { accessToken: "a2", refreshToken: "r2", expiresIn: 900 };

describe("requestRefresh", () => {
  it("a 200 gives the new session", async () => {
    assert.deepEqual(await requestRefresh(answer(200, session), "https://api", "r1"), { kind: "refreshed", session });
  });

  it("sends the saved refresh token to the refresh endpoint", async () => {
    const calls: { url: string; body: unknown }[] = [];
    const spy = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify(session), { status: 200 });
    }) as unknown as typeof fetch;
    await requestRefresh(spy, "https://api", "r1");
    assert.deepEqual(calls, [{ url: "https://api/api/auth/refresh", body: { refreshToken: "r1" } }]);
  });

  it("only a 401 ends the session", async () => {
    assert.equal((await requestRefresh(answer(401, { error: "Session expired" }), "", "r1")).kind, "rejected");
    for (const status of [400, 403, 404, 429, 500, 502, 503]) {
      assert.equal((await requestRefresh(answer(status, {}), "", "r1")).kind, "unavailable", String(status));
    }
  });

  it("no signal, a Wi-Fi login page or half an answer keeps the session", async () => {
    assert.equal((await requestRefresh(throws, "", "r1")).kind, "unavailable");
    assert.equal((await requestRefresh(answer(200, "<html>Sign in to Wi-Fi</html>"), "", "r1")).kind, "unavailable");
    assert.equal((await requestRefresh(answer(200, { accessToken: "a2" }), "", "r1")).kind, "unavailable");
    assert.equal((await requestRefresh(answer(200, null), "", "r1")).kind, "unavailable");
  });
});

describe("startSession (opening the app)", () => {
  /** A phone with a saved refresh token, wired as lib/session.ts is. */
  const phone = (fetchFn: typeof fetch, saved: string | null = "r1") => {
    let token = saved;
    return {
      load: async () => token !== null,
      hasSession: () => token !== null,
      refresh: async () => {
        const result = await requestRefresh(fetchFn, "", token!);
        if (result.kind === "rejected") token = null;
      },
    };
  };

  it("stays signed in with no signal", async () => {
    assert.equal(await startSession(phone(throws)), true);
  });

  it("stays signed in when the server is in trouble", async () => {
    assert.equal(await startSession(phone(answer(500, {}))), true);
  });

  it("signs out when the server says the session is dead", async () => {
    assert.equal(await startSession(phone(answer(401, {}))), false);
  });

  it("is signed out with nothing saved, and asks the server nothing", async () => {
    let asked = false;
    const p = phone(throws, null);
    assert.equal(await startSession({ ...p, refresh: async () => void (asked = true) }), false);
    assert.equal(asked, false);
  });

  it("opens after the wait when the answer does not come", async () => {
    assert.equal(START_WAIT_MS, 5000);
    const p = phone(throws);
    assert.equal(await startSession({ ...p, refresh: () => new Promise(() => undefined), waitMs: 5 }), true);
  });

  it("a refresh that throws does not sign the passenger out", async () => {
    const p = phone(throws);
    assert.equal(await startSession({ ...p, refresh: async () => { throw new Error("storage"); } }), true);
  });
});

describe("requestPasswordReset", () => {
  it("says sent only when the server says so", async () => {
    assert.equal(await requestPasswordReset(answer(200, { message: "Link sent." }), "", "a@b.c"), "Link sent.");
  });

  it("never says sent for any other answer", async () => {
    await assert.rejects(requestPasswordReset(answer(429, { error: "Too many tries." }), "", "a@b.c"), /Too many tries\./);
    await assert.rejects(requestPasswordReset(answer(500, "oops"), "", "a@b.c"), new RegExp(RESET_FAILED_MESSAGE));
    await assert.rejects(requestPasswordReset(answer(200, "<html></html>"), "", "a@b.c"), new RegExp(RESET_FAILED_MESSAGE));
    await assert.rejects(requestPasswordReset(answer(202, { message: "Link sent." }), "", "a@b.c"), new RegExp(RESET_FAILED_MESSAGE));
    await assert.rejects(requestPasswordReset(throws, "", "a@b.c"), /Network request failed/);
  });
});

// The rest needs React Native, which these tests cannot load.
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("session wiring", () => {
  it("lib/session.ts clears the session on a rejected refresh only", () => {
    const src = read("./session.ts");
    const refresh = src.slice(src.indexOf("async function doRefresh"), src.indexOf("export async function getAccessToken"));
    assert.match(refresh, /await requestRefresh</);
    assert.match(refresh, /result\.kind === "rejected"\) await clearSession\(\)/);
    assert.equal(refresh.match(/clearSession\(\)/g)?.length, 1);
  });

  it("a late 401 after the app has opened still opens the login screen", () => {
    const auth = read("../contexts/AuthContext.tsx");
    assert.match(auth, /onSessionChange\(\(\) => \{\s*const signedIn = hasSession\(\);\s*setAuthed\(signedIn\);/);
  });

  it("the sign-in screens show the no-signal words, not the raw error", () => {
    for (const file of ["login", "signup"]) {
      const src = read(`../app/(auth)/${file}.tsx`);
      assert.match(src, /offlineAwareErrorMessage\(/, file);
      assert.doesNotMatch(src, /err\?\.message/, file);
    }
  });

  it("Sign out asks first", () => {
    assert.match(read("./confirm-sign-out.ts"), /"Sign out\?",\s*"You need signal to sign in again\."/);
    assert.match(read("../app/(tabs)/profile.tsx"), /onPress=\{\(\) => confirmSignOut\(signOut\)\}/);
    assert.match(read("../app/_layout.tsx"), /onSignOut=\{\(\) => confirmSignOut\(signOut\)\}/);
  });

  it("the no-signal bar's measured height is part of the top inset of every screen", () => {
    const layout = read("../app/_layout.tsx");
    assert.match(layout, /<SafeAreaInsetsContext\.Provider value=\{screenInsets\}>\s*<Stack /);
    assert.match(layout, /top: insets\.top \+ bannerHeight/);
    assert.match(layout, /onHeight=\{setMeasuredBanner\}/);
    assert.doesNotMatch(read("../components/DeferredReconsentBanner.tsx"), /\? 30 : 0/);
  });
});
