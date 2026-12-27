import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createSignOuts, type SignOutBody } from "./pending-sign-out";

type Answer = number | "no signal" | "never";

/** One phone: its storage stays when the app starts again. */
function phone(saved: string | null = null) {
  const p = {
    saved,
    storage: "ok" as "ok" | "broken",
    inUse: null as string | null,
    answer: "no signal" as Answer,
    sent: [] as SignOutBody[],
    stopped: 0,
    start: () =>
      createSignOuts({
        read: async () => {
          if (p.storage === "broken") throw new Error("storage");
          return p.saved;
        },
        write: async (text) => {
          if (p.storage === "broken") throw new Error("storage");
          p.saved = text;
        },
        pushTokenInUse: async () => p.inUse,
        post: async (body, signal) => {
          p.sent.push(body);
          signal.addEventListener("abort", () => (p.stopped += 1));
          if (p.answer === "no signal") throw new TypeError("Network request failed");
          if (p.answer === "never") return new Promise(() => undefined);
          return { status: p.answer };
        },
        timeoutMs: 5,
      }),
  };
  return p;
}
const anna = { refreshToken: "anna-refresh", pushToken: "ExponentPushToken[phone]" };
const ben = { refreshToken: "ben-refresh", pushToken: "ExponentPushToken[phone]" };

describe("a sign-out the server has not heard of", () => {
  it("is kept without signal, also when the app is closed, and sent when the signal is back", async () => {
    const p = phone();
    const app = p.start();
    await app.add(anna);
    await app.flush();
    assert.ok(p.saved?.includes("anna-refresh"));
    p.answer = 204;
    p.sent = [];
    await p.start().flush();
    assert.deepEqual(p.sent, [anna]);
    assert.equal(p.saved, null);
  });

  it("only the server's own 204 clears it: a Wi-Fi login page answers 200", async () => {
    for (const answer of [200, 302, 404, 429, 500, 502, "no signal", "never"] as const) {
      const p = phone();
      const app = p.start();
      await app.add(anna);
      p.answer = answer;
      await app.flush();
      assert.ok(p.saved?.includes("anna-refresh"), String(answer));
      assert.equal(p.stopped, answer === "never" ? 1 : 0, String(answer));
    }
  });

  it("asks the server nothing when there is nothing to tell", async () => {
    const p = phone();
    await p.start().flush();
    assert.deepEqual(p.sent, []);
  });

  it("leaves the phone's notifications alone once somebody signed in here again", async () => {
    const p = phone();
    const app = p.start();
    await app.add(anna);
    // The same passenger may be back: the server would take their phone off.
    p.inUse = anna.pushToken;
    p.answer = 204;
    await app.flush();
    assert.deepEqual(p.sent, [{ refreshToken: "anna-refresh" }]);
    assert.equal(p.saved, null);
  });

  it("a phone without a push token sends none, never null", async () => {
    const p = phone();
    const app = p.start();
    await app.add({ refreshToken: "anna-refresh", pushToken: null });
    p.answer = 204;
    await app.flush();
    assert.deepEqual(p.sent, [{ refreshToken: "anna-refresh" }]);
  });

  it("two accounts: each is sent, and one that fails does not lose the other", async () => {
    const p = phone();
    const app = p.start();
    await app.add(anna);
    await app.add(ben);
    await app.flush();
    assert.deepEqual(p.sent.map((body) => body.refreshToken), ["anna-refresh", "ben-refresh"]);
    p.answer = 204;
    p.sent = [];
    await app.flush();
    assert.deepEqual(p.sent, [anna, ben]);
    assert.equal(p.saved, null);
  });

  it("one made while another is being sent is sent too, and none twice at a time", async () => {
    const p = phone();
    const app = p.start();
    await app.add(anna);
    p.answer = 204;
    const first = app.flush();
    await app.add(ben);
    const second = app.flush();
    assert.equal(first, second);
    await second;
    assert.deepEqual(p.sent, [anna, ben]);
    assert.equal(p.saved, null);
  });

  it("a phone that cannot use its storage still tells the server", async () => {
    const p = phone();
    p.storage = "broken";
    p.answer = 204;
    const app = p.start();
    await app.add(anna);
    await app.flush();
    assert.deepEqual(p.sent, [anna]);
  });

  it("ignores a saved list it cannot read, and keeps the last five", async () => {
    for (const saved of ["not json", "{}", '[{"pushToken":"x"},null,3]']) {
      const p = phone(saved);
      await p.start().flush();
      assert.deepEqual(p.sent, [], saved);
    }
    const p = phone();
    const app = p.start();
    for (let n = 1; n <= 7; n++) await app.add({ refreshToken: `refresh-${n}`, pushToken: null });
    assert.deepEqual(JSON.parse(p.saved!).map((item: SignOutBody) => item.refreshToken), [3, 4, 5, 6, 7].map((n) => `refresh-${n}`));
  });
});

// The rest needs React Native, which these tests cannot load.
describe("sign-out wiring", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");

  it("the record is saved before the phone forgets the session", () => {
    const out = read("./session.ts").match(/export async function signOut[\s\S]*?\n\}/)?.[0] ?? "";
    const at = (what: string) => {
      const index = out.indexOf(what);
      assert.notEqual(index, -1, what);
      return index;
    };
    assert.ok(at("await signOuts.add({ refreshToken: token, pushToken })") < at("AsyncStorage.removeItem(PUSH_TOKEN_KEY)"));
    assert.ok(at("AsyncStorage.removeItem(PUSH_TOKEN_KEY)") < at("await clearSession()"));
    assert.ok(at("await clearSession()") < at("void finishSignOuts()"), "the phone does not wait for the server");
  });

  it("the refresh token is kept in the secure storage, as the session's own", () => {
    const src = read("./session.ts");
    assert.match(src, /SecureStore\.setItemAsync\(SIGN_OUTS_KEY, /);
    assert.match(src, /SecureStore\.deleteItemAsync\(SIGN_OUTS_KEY\)/);
  });

  it("it is sent when the app starts, when the signal is back and when the app is opened again", () => {
    const auth = read("../contexts/AuthContext.tsx");
    assert.match(auth, /void finishSignOuts\(\);\s*const stopOnline = onlineManager\.subscribe\(\(online\) => \{\s*if \(online\) void finishSignOuts\(\);\s*\}\);/);
    // On a weak signal the phone was never offline, so no signal "comes back".
    assert.match(auth, /AppState\.addEventListener\("change", \(state\) => \{\s*if \(state === "active"\) void finishSignOuts\(\);\s*\}\);/);
    assert.match(auth, /stopOnline\(\);\s*appState\.remove\(\);/);
  });

  it("a new sign-in is registered for notifications after the old sign-out, not before", () => {
    const push = read("../hooks/usePushNotifications.ts");
    const wait = push.indexOf("await finishSignOuts();");
    assert.ok(wait > 0 && wait < push.indexOf("await registerNotificationDevice("));
  });

  it("an old sign-out sent while the same passenger is being registered does not take the phone off", () => {
    const push = read("../hooks/usePushNotifications.ts");
    const noted = push.indexOf("await AsyncStorage.setItem(PUSH_TOKEN_KEY, token);");
    assert.ok(noted > push.indexOf("await finishSignOuts();"));
    assert.ok(noted < push.indexOf("await registerNotificationDevice("), "the token is noted as in use before it is registered");
    // Not registered: then the old account's notices must still stop here. After
    // a sign-out the note is no longer this one's to remove.
    assert.match(push, /catch \{\s*if \(active && !previous\) await AsyncStorage\.removeItem\(PUSH_TOKEN_KEY\);\s*\}/);
  });
});
