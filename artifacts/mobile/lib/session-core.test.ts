import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { OFFLINE_ACTION_MESSAGE, offlineAwareErrorMessage } from "./offline-errors";
import {
  isSession,
  REFRESH_TIMEOUT_MS,
  refreshSession,
  requestPasswordReset,
  requestRefresh,
  RESET_FAILED_MESSAGE,
  START_WAIT_MS,
  startSession,
  tokenForRequest,
} from "./session-core";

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

describe("requestRefresh with a dead connection", () => {
  it("gives up, so the next request can ask again within the server's 60 s", async () => {
    assert.ok(REFRESH_TIMEOUT_MS >= START_WAIT_MS && REFRESH_TIMEOUT_MS <= 20_000);
    let aborted = false;
    const silent = ((_url: string, init: RequestInit) => {
      init.signal!.addEventListener("abort", () => (aborted = true));
      return new Promise(() => undefined);
    }) as unknown as typeof fetch;
    assert.equal((await requestRefresh(silent, "", "r1", 5)).kind, "unavailable");
    assert.equal(aborted, true);
  });

  it("gives up on an answer that stops halfway", async () => {
    const half = (async () => ({ ok: true, status: 200, json: () => new Promise(() => undefined) })) as unknown as typeof fetch;
    assert.equal((await requestRefresh(half, "", "r1", 5)).kind, "unavailable");
  });
});

describe("refreshSession", () => {
  /** The token store of lib/session.ts, without the phone. */
  const store = (fetchFn: typeof fetch, saved: string | null = "r1") => {
    const s = {
      token: saved,
      cleared: 0,
      run: () =>
        refreshSession({
          fetchFn,
          baseUrl: "",
          currentToken: () => s.token,
          save: async (next) => void (s.token = next.refreshToken),
          clear: async () => {
            s.token = null;
            s.cleared += 1;
          },
        }),
    };
    return s;
  };

  it("saves the new session and gives its access token", async () => {
    const s = store(answer(200, session));
    assert.equal(await s.run(), "a2");
    assert.equal(s.token, "r2");
  });

  it("clears the session on a 401 only", async () => {
    const dead = store(answer(401, {}));
    assert.equal(await dead.run(), null);
    assert.equal(dead.cleared, 1);
    for (const fetchFn of [throws, answer(500, {}), answer(429, {}), answer(200, "<html></html>")]) {
      const s = store(fetchFn);
      assert.equal(await s.run(), null);
      assert.equal(s.token, "r1");
      assert.equal(s.cleared, 0);
    }
  });

  it("asks nothing when signed out", async () => {
    let asked = false;
    const s = store((async () => void (asked = true)) as unknown as typeof fetch, null);
    assert.equal(await s.run(), null);
    assert.equal(asked, false);
  });

  it("an answer that comes after sign-out does not sign the person in again", async () => {
    let send!: (r: Response) => void;
    const s = store((() => new Promise<Response>((resolve) => (send = resolve))) as unknown as typeof fetch);
    const pending = s.run();
    s.token = null;
    send(new Response(JSON.stringify(session), { status: 200 }));
    assert.equal(await pending, null);
    assert.equal(s.token, null);
  });

  it("a late 401 for the old account does not sign out the new one", async () => {
    let send!: (r: Response) => void;
    const s = store((() => new Promise<Response>((resolve) => (send = resolve))) as unknown as typeof fetch);
    const pending = s.run();
    s.token = "other-account";
    send(new Response("{}", { status: 401 }));
    assert.equal(await pending, null);
    assert.equal(s.token, "other-account");
    assert.equal(s.cleared, 0);
  });
});

describe("tokenForRequest (every API call)", () => {
  it("gives the token, or none when signed out", async () => {
    assert.equal(await tokenForRequest(async () => "a1", () => true), "a1");
    assert.equal(await tokenForRequest(async () => null, () => false), null);
  });

  it("signed in but no token: fails as no signal, not as a 401 from an unsigned call", async () => {
    const error = await tokenForRequest(async () => null, () => true).then(() => null, (e: unknown) => e);
    assert.equal(offlineAwareErrorMessage(error), OFFLINE_ACTION_MESSAGE);
  });
});

describe("isSession", () => {
  it("accepts a real answer only", () => {
    assert.equal(isSession(session), true);
    for (const bad of [null, undefined, {}, "<html>", { accessToken: "a" }, { accessToken: "", refreshToken: "r" }]) {
      assert.equal(isSession(bad), false, JSON.stringify(bad));
    }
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

  it("opens the login screen when the phone cannot read the saved session", async () => {
    const p = phone(throws, null);
    assert.equal(await startSession({ ...p, load: async () => { throw new Error("storage"); } }), false);
  });

  it("stays signed in when only the clean-up after reading failed", async () => {
    const p = phone(throws);
    assert.equal(await startSession({ ...p, load: async () => { throw new Error("storage"); } }), true);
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
  it("lib/session.ts refreshes through refreshSession with its own store", () => {
    const src = read("./session.ts").replace(/\r\n/g, "\n");
    assert.match(src, /currentToken: \(\) => refreshToken,\s*save: persistSession,\s*clear: clearSession,/);
  });

  it("a new token is kept also when the passenger just left the app, where the answer of fetch would wait", async () => {
    assert.match(read("./session.ts"), /fetchFn: backgroundFetch,/);
    // Its time runs on the phone itself: the app's own timers stand still there.
    let limit: number | undefined;
    const spy: Parameters<typeof requestRefresh>[0] = async (_url, init) => {
      limit = init.timeoutMs;
      return new Response(JSON.stringify(session));
    };
    assert.equal((await requestRefresh(spy, "", "r1")).kind, "refreshed");
    assert.equal(limit, REFRESH_TIMEOUT_MS);
  });

  it("sign-out does not wait forever without signal", () => {
    const src = read("./session.ts");
    const out = src.slice(src.indexOf("export async function signOut"));
    assert.match(out, /within\(getAccessToken\(\), START_WAIT_MS, null\)/);
    assert.match(out, /await within\(\s*fetch\(`\$\{base\(\)\}\/api\/notifications\/device`/);
  });

  it("sign-in and sign-up refuse an answer that is not a session", () => {
    assert.equal(read("./session.ts").match(/if \(!isSession\(data\)\) throw new Error/g)?.length, 2);
  });

  it("every API call gets its token through tokenForRequest", () => {
    assert.match(read("../contexts/AuthContext.tsx"), /setAuthTokenGetter\(\(\) => tokenForRequest\(getAccessToken, hasSession\)\)/);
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
