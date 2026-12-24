/** Release 2 review, finding 31: a sign-out without signal is told to the server later. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PENDING_SIGN_OUTS_KEY, createPendingSignOuts, type PendingSignOut } from "./pending-sign-out-core";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: async (k: string) => data.get(k) ?? null,
    setItem: async (k: string, v: string) => void data.set(k, v),
    removeItem: async (k: string) => void data.delete(k),
  };
}
const entry = (userId: string, over: Partial<PendingSignOut> = {}): PendingSignOut => ({
  userId, refreshToken: `refresh-${userId}`, pushToken: "ExponentPushToken[phone]", ...over,
});
/** A server that records what it hears. `up`: whether it can be reached. */
function server() {
  const heard: PendingSignOut[] = [];
  const state = { up: true, heard };
  return {
    state,
    send: async (e: PendingSignOut) => {
      if (!state.up) throw new TypeError("Network request failed");
      heard.push(e);
      return true;
    },
  };
}

test("no signal: the sign-out is kept, also when the app is closed, and sent when it can be", async () => {
  const storage = memoryStorage();
  const { state, send } = server();
  state.up = false;
  const before = createPendingSignOuts({ storage, send });
  await before.add(entry("ana"));
  await before.sendAll();
  assert.deepEqual(state.heard, []);
  // The app was closed and opened again.
  const after = createPendingSignOuts({ storage, send });
  state.up = true;
  await after.sendAll();
  assert.deepEqual(state.heard, [entry("ana")]);
  assert.equal(storage.data.has(PENDING_SIGN_OUTS_KEY), false, "nothing is left on the phone");
  await after.sendAll();
  assert.equal(state.heard.length, 1);
});

test("an answer that is not the server's yes keeps it", async () => {
  const storage = memoryStorage();
  let yes = false;
  const pending = createPendingSignOuts({ storage, send: async () => yes });
  await pending.add(entry("ana"));
  await pending.sendAll();
  assert.equal(storage.data.has(PENDING_SIGN_OUTS_KEY), true);
  yes = true;
  await pending.sendAll();
  assert.equal(storage.data.has(PENDING_SIGN_OUTS_KEY), false);
});

test("the same driver signed in again on this phone: the old sign-out would end their duty, so it goes", async () => {
  const storage = memoryStorage();
  const { state, send } = server();
  const pending = createPendingSignOuts({ storage, send });
  await pending.add(entry("ana"));
  await pending.add(entry("ben"));
  await pending.forgetUser("ana");
  await pending.sendAll();
  assert.deepEqual(state.heard.map((e) => e.userId), ["ben"]);
});

test("one that fails does not hold back the next", async () => {
  const storage = memoryStorage();
  const heard: string[] = [];
  const pending = createPendingSignOuts({
    storage,
    send: async (e) => {
      if (e.userId === "ana") throw new Error("HTTP 500");
      heard.push(e.userId ?? "");
      return true;
    },
  });
  await pending.add(entry("ana"));
  await pending.add(entry("ben"));
  await pending.sendAll();
  assert.deepEqual(heard, ["ben"]);
  assert.match(storage.data.get(PENDING_SIGN_OUTS_KEY)!, /refresh-ana/);
  assert.doesNotMatch(storage.data.get(PENDING_SIGN_OUTS_KEY)!, /refresh-ben/);
});

test("one sender: a sign-out during a send is sent too, and nothing twice", async () => {
  const storage = memoryStorage();
  const heard: string[] = [];
  let answer!: () => void;
  const waiting = new Promise<void>((resolve) => (answer = resolve));
  const pending = createPendingSignOuts({
    storage,
    send: async (e) => {
      heard.push(e.userId ?? "");
      if (e.userId === "ana") await waiting;
      return true;
    },
  });
  await pending.add(entry("ana"));
  const first = pending.sendAll();
  // Signing out never waits for the send before it.
  await pending.add(entry("ben"));
  const second = pending.sendAll();
  let settled = false;
  void pending.settled().then(() => (settled = true));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(settled, false, "settled() waits for what is on its way");
  answer();
  await Promise.all([first, second, pending.settled()]);
  assert.deepEqual(heard, ["ana", "ben"]);
  assert.equal(storage.data.has(PENDING_SIGN_OUTS_KEY), false);
});

test("a damaged or unreadable record is no record, and nothing here ever throws at the sign-in", async () => {
  const storage = memoryStorage();
  const { state, send } = server();
  for (const bad of ["{", "null", '{"a":1}', '[1,{"userId":"ana"}]']) {
    storage.data.set(PENDING_SIGN_OUTS_KEY, bad);
    await createPendingSignOuts({ storage, send }).sendAll();
  }
  assert.deepEqual(state.heard, []);
  const broken = createPendingSignOuts({
    storage: { ...storage, getItem: async () => Promise.reject(new Error("Keystore")) },
    send,
  });
  await broken.add(entry("ana"));
  assert.deepEqual(state.heard, [entry("ana")], "it cannot be kept, so it is sent at once");
  await broken.forgetUser("ana");
  await broken.sendAll();
});

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("wiring: kept before the session goes, sent after it, with the phone's push token", () => {
  const session = read("./session.ts");
  const signOut = session.slice(session.indexOf("export async function signOut("), session.indexOf("export async function requestPasswordReset("));
  assert.match(
    signOut,
    /await keepSignOut\(\{ userId, refreshToken: newest, pushToken \}\);[\s\S]*await clearSession\(\);\n  void sendPendingSignOuts\(\);/,
  );
  // The refresh above may have changed it.
  assert.match(signOut, /await getAccessToken\(\);[\s\S]*const newest = refreshToken \?\? token;/);
  // An older server ignores the push token in the sign-out.
  assert.match(signOut, /\/api\/notifications\/device/);
  // Signing in and signing up, but not a refresh of the session.
  assert.equal(session.match(/await forgetSignOuts\(data\.user\.id\);\n  await persistSession\(data\);/g)?.length, 2);
  assert.equal(session.match(/forgetSignOuts\(/g)?.length, 2);
});

test("wiring: a secret, so in the phone's safe storage; only the server's own 204 clears it", () => {
  const lib = read("./pending-sign-out.ts");
  assert.match(lib, /SecureStore\.setItemAsync/);
  assert.match(lib, /\/api\/auth\/logout/);
  assert.match(lib, /status === 204/);
  assert.match(lib, /abort\(\)/);
});

test("wiring: sent at app start and when signal is back, also with nobody signed in", () => {
  const network = read("./network.ts");
  assert.match(network, /if \(wasOffline && !next\) void sendPendingSignOuts\(\);/);
  assert.match(network, /started = true;\n[^}]*void sendPendingSignOuts\(\);/);
});

test("wiring: this phone is registered again only after an old sign-out is on the server", () => {
  const hook = read("../hooks/usePushNotifications.ts");
  assert.match(hook, /await signOutsSettled\(\);\n\s*await registerNotificationDevice\(/);
});
