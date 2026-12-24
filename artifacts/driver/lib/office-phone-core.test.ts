/** The MOVE office number for the "Call the office" buttons, kept on the phone. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { OFFICE_PHONE_KEY, createOfficePhoneStore } from "./office-phone-core";

const HOUR = 60 * 60 * 1000;
const START = Date.parse("2026-12-24T01:00:00.000Z");
const LUNA = "09171234567";
const CONNER = "0781234567";
const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });
const noSignal = () => new TypeError("Network request failed");

/** A phone with one signed-in driver and a server that answers when the test says so. */
function phone(initial: Record<string, string> = {}, owner: string | null = "driver-1", limitMs = 60_000) {
  const disk = new Map(Object.entries(initial));
  const calls: { answer: (body: unknown) => void; fail: (error: unknown) => void; signal: AbortSignal }[] = [];
  const shown: (string | null)[] = [];
  let signedIn = owner;
  let time = START;
  let full = false;
  const store = createOfficePhoneStore({
    storage: {
      getItem: async (k) => disk.get(k) ?? null,
      setItem: async (k, v) => {
        if (full) throw new Error("disk full");
        disk.set(k, v);
      },
      removeItem: async (k) => void disk.delete(k),
    },
    signedIn: async () => signedIn,
    ask: (signal) =>
      new Promise((resolve, reject) =>
        calls.push({ answer: resolve as (body: unknown) => void, fail: reject, signal }),
      ),
    now: () => time,
    limitMs,
  });
  store.subscribe(() => shown.push(store.getPhone()));
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 1));
  return {
    store,
    calls,
    shown,
    settle,
    raw: () => disk.get(OFFICE_PHONE_KEY),
    disk: () => Object.fromEntries(disk),
    signIn: (id: string | null) => (signedIn = id),
    later: (ms: number) => (time += ms),
    fill: () => (full = true),
    /** Asks, and gives this answer (or failure) to the newest request. */
    async ask(reply: { body: unknown } | { error: unknown }) {
      const before = calls.length;
      const done = store.refresh();
      await settle();
      assert.equal(calls.length, before + 1, "the server is asked");
      if ("body" in reply) calls[before].answer(reply.body);
      else calls[before].fail(reply.error);
      await done;
      await settle();
    },
    /** A refresh that must not reach the server. */
    async asksNothing(why: string) {
      const before = calls.length;
      await store.refresh();
      assert.equal(calls.length, before, why);
    },
  };
}

/** A phone that got this number before and was closed. */
async function savedPhone(number = LUNA) {
  const before = phone();
  await before.ask({ body: { phone: number } });
  return before.disk();
}

test("after sign-in the number is asked, shown at once and saved", async () => {
  const p = phone();
  await p.store.load();
  assert.equal(p.store.getPhone(), null);
  await p.ask({ body: { phone: LUNA } });
  assert.equal(p.store.getPhone(), LUNA);
  assert.deepEqual(p.shown, [LUNA], "the buttons hear of it");
  assert.equal(JSON.parse(p.raw()!).phone, LUNA);
  assert.equal(JSON.parse(p.raw()!).owner, "driver-1");
});

test("cold start without signal: the saved number is there before anybody is asked", async () => {
  const p = phone(await savedPhone());
  await p.store.load();
  assert.equal(p.store.getPhone(), LUNA);
  assert.equal(p.calls.length, 0);
  p.later(2 * HOUR);
  await p.ask({ error: noSignal() });
  assert.equal(p.store.getPhone(), LUNA);
});

test("a server that never answers: the number stays, and the next opening asks again", async () => {
  const p = phone(await savedPhone(), "driver-1", 5);
  p.later(2 * HOUR);
  await p.store.refresh();
  assert.equal(p.calls.length, 1);
  assert.equal(p.calls[0].signal.aborted, true, "the request does not hang on");
  assert.equal(p.store.getPhone(), LUNA);
  const again = p.store.refresh();
  while (p.calls.length < 2) await Promise.resolve();
  p.calls[1].answer({ phone: CONNER });
  await again;
  assert.equal(p.store.getPhone(), CONNER);
});

test("an old server has no such address: the saved number stays, on the phone too", async () => {
  const disk = await savedPhone();
  const p = phone(disk);
  p.later(2 * HOUR);
  await p.ask({ error: httpError(404) });
  assert.equal(p.store.getPhone(), LUNA);
  assert.deepEqual(p.disk(), disk);
  const fresh = phone();
  await fresh.ask({ error: httpError(404) });
  assert.equal(fresh.store.getPhone(), null, "no number, so no call button");
});

test("null means there is no number: it is cleared, on the phone too", async () => {
  const p = phone(await savedPhone());
  p.later(2 * HOUR);
  await p.ask({ body: { phone: null } });
  assert.equal(p.store.getPhone(), null);
  assert.equal(p.raw(), undefined);
});

test("a failed read, or an answer that is not from MOVE, keeps the saved number", async () => {
  const replies = [
    { error: httpError(500) },
    { error: httpError(401) },
    { error: noSignal() },
    // A Wi-Fi sign-in page comes with status 200.
    { error: httpError(200) },
    { body: "<html>Sign in to the Wi-Fi</html>" },
    { body: null },
    { body: {} },
    { body: { phone: 917 } },
    { body: { phone: "" } },
    { body: { phone: "call us" } },
  ];
  for (const reply of replies) {
    const p = phone(await savedPhone());
    p.later(2 * HOUR);
    await p.ask(reply);
    assert.equal(p.store.getPhone(), LUNA, JSON.stringify(reply));
    assert.equal(JSON.parse(p.raw()!).phone, LUNA, JSON.stringify(reply));
  }
});

test("not more than once an hour, also after the app was closed", async () => {
  const p = phone();
  await p.ask({ body: { phone: LUNA } });
  await p.asksNothing("just asked");
  p.later(HOUR - 1);
  await p.asksNothing("59 minutes");
  const reopened = phone(p.disk());
  await reopened.asksNothing("the hour is saved with the number");
  p.later(1);
  await p.ask({ body: { phone: CONNER } });
  assert.equal(p.store.getPhone(), CONNER);
});

test("without a number it is asked every time", async () => {
  const p = phone();
  await p.ask({ body: { phone: null } });
  await p.ask({ error: httpError(404) });
  await p.ask({ body: { phone: LUNA } });
  assert.equal(p.store.getPhone(), LUNA);
});

test("the hour starts when the server answers, also with an error; without signal it does not start", async () => {
  const p = phone(await savedPhone());
  p.later(2 * HOUR);
  await p.ask({ error: noSignal() });
  await p.ask({ error: httpError(200) });
  await p.ask({ error: httpError(503) });
  await p.asksNothing("the server was reached");
});

test("a phone clock that was put back does not stop the asking", async () => {
  const p = phone(await savedPhone());
  p.later(-48 * HOUR);
  await p.ask({ body: { phone: CONNER } });
  assert.equal(p.store.getPhone(), CONNER);
});

test("another town means another number: it is asked at once, not after the hour", async () => {
  const p = phone();
  await p.ask({ body: { phone: LUNA } });
  // The profile is read after the sign-in: nothing changed.
  await p.store.townIs(null);
  assert.equal(p.calls.length, 1);
  const chosen = p.store.townIs("Conner");
  await p.settle();
  assert.equal(p.calls.length, 2, "the driver picked a town");
  assert.equal(p.store.getPhone(), LUNA, "the button stays while it is asked");
  p.calls[1].answer({ phone: CONNER });
  await chosen;
  assert.equal(p.store.getPhone(), CONNER);
  await p.store.townIs("Conner");
  await p.asksNothing("the same town, and just asked");
});

test("an answer from before the town changed does not count", async () => {
  const p = phone();
  await p.store.townIs(null);
  const old = p.store.refresh();
  await p.settle();
  const chosen = p.store.townIs("Conner");
  await p.settle();
  assert.equal(p.calls.length, 2, "the old request does not hold up the new one");
  p.calls[0].answer({ phone: LUNA });
  await old;
  assert.equal(p.store.getPhone(), null);
  p.calls[1].answer({ phone: CONNER });
  await chosen;
  assert.equal(p.store.getPhone(), CONNER);
});

test("a town that changed without signal is asked at the next opening, also after the app was closed", async () => {
  const p = phone(await savedPhone());
  await p.store.townIs("Luna");
  const changed = p.store.townIs("Conner");
  await p.settle();
  p.calls[0].fail(noSignal());
  await changed;
  await p.settle();
  assert.equal(p.store.getPhone(), LUNA);
  const reopened = phone(p.disk());
  await reopened.ask({ body: { phone: CONNER } });
  assert.equal(reopened.store.getPhone(), CONNER);
  await p.ask({ body: { phone: CONNER } });
  assert.equal(p.store.getPhone(), CONNER);
});

test("opening the app and signal coming back at the same moment ask once", async () => {
  const p = phone();
  const both = [p.store.refresh(), p.store.refresh()];
  await p.settle();
  assert.equal(p.calls.length, 1);
  p.calls[0].answer({ phone: LUNA });
  await Promise.all(both);
  assert.equal(p.store.getPhone(), LUNA);
});

test("sign-out clears the number, on the phone too", async () => {
  const p = phone(await savedPhone());
  await p.store.load();
  p.signIn(null);
  await p.store.forget();
  assert.equal(p.store.getPhone(), null);
  assert.equal(p.raw(), undefined);
  await p.asksNothing("nobody is signed in");
});

test("an answer that arrives after sign-out is dropped", async () => {
  const p = phone();
  const asked = p.store.refresh();
  await p.settle();
  p.signIn(null);
  await p.store.forget();
  p.calls[0].answer({ phone: LUNA });
  await asked;
  await p.settle();
  assert.equal(p.store.getPhone(), null);
  assert.equal(p.raw(), undefined);
});

test("signed out and in again as the same driver: only the new answer counts", async () => {
  const p = phone();
  const old = p.store.refresh();
  await p.settle();
  await p.store.forget();
  const fresh = p.store.refresh();
  await p.settle();
  assert.equal(p.calls.length, 2, "the old request does not hold up the new one");
  p.calls[1].answer({ phone: CONNER });
  await fresh;
  p.calls[0].answer({ phone: LUNA });
  await old;
  assert.equal(p.store.getPhone(), CONNER);
});

test("a sign-out while the phone is still being read brings nothing back", async () => {
  const p = phone(await savedPhone());
  const reading = p.store.load();
  p.signIn(null);
  await p.store.forget();
  await reading;
  assert.equal(p.store.getPhone(), null);
  assert.equal(p.raw(), undefined);
});

test("another driver on the same phone never keeps the number of the first, also without signal", async () => {
  const p = phone(await savedPhone(), "driver-2");
  const asked = p.store.refresh();
  await p.settle();
  assert.equal(p.store.getPhone(), null);
  assert.equal(p.raw(), undefined);
  assert.equal(p.calls.length, 1, "asked at once, whatever the first driver's hour says");
  p.calls[0].answer({ phone: CONNER });
  await asked;
  assert.equal(p.store.getPhone(), CONNER);
  assert.equal(JSON.parse(p.raw()!).owner, "driver-2");
});

test("a late answer for the first driver is not given to the second", async () => {
  const p = phone();
  const first = p.store.refresh();
  await p.settle();
  // The session ended by itself, so nothing was forgotten.
  p.signIn("driver-2");
  const second = p.store.refresh();
  await p.settle();
  assert.equal(p.calls.length, 2, "the second driver does not wait for the first one's request");
  p.calls[0].answer({ phone: LUNA });
  await first;
  assert.equal(p.store.getPhone(), null);
  p.calls[1].answer({ phone: CONNER });
  await second;
  assert.equal(p.store.getPhone(), CONNER);
});

test("a session that ended by itself keeps the number, for the SOS card on the sign-in screen", async () => {
  const p = phone(await savedPhone(), null);
  await p.asksNothing("nobody is signed in");
  assert.equal(p.store.getPhone(), LUNA);
});

test("a broken copy on the phone is no number", async () => {
  const good = JSON.parse((await savedPhone())[OFFICE_PHONE_KEY]);
  for (const bad of [
    "",
    "{",
    "null",
    "[]",
    JSON.stringify({ ...good, v: 2 }),
    JSON.stringify({ ...good, owner: null }),
    JSON.stringify({ ...good, phone: "call us" }),
    JSON.stringify({ ...good, phone: null }),
    JSON.stringify({ ...good, askedAt: "today" }),
  ]) {
    const p = phone({ [OFFICE_PHONE_KEY]: bad });
    await p.store.load();
    assert.equal(p.store.getPhone(), null, bad);
  }
});

test("a full phone still shows the new number, and keeps no older one", async () => {
  const p = phone(await savedPhone());
  p.later(2 * HOUR);
  p.fill();
  await p.ask({ body: { phone: CONNER } });
  assert.equal(p.store.getPhone(), CONNER);
  assert.equal(p.raw(), undefined);
});

// --- Wiring ------------------------------------------------------------------------------

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("wiring: read at app start; asked after sign-in, when the app is opened and when signal is back", () => {
  const lib = read("./office-phone.ts");
  assert.match(lib, /^void store\.load\(\);$/m);
  assert.match(lib, /onlineManager\.subscribe\(\(online\) => \{\n\s*if \(online\) refreshOfficePhone\(\);/);
  assert.match(lib, /AppState\.addEventListener\("change", \(state\) => \{\n\s*if \(state === "active"\) refreshOfficePhone\(\);/);
  // The stored account id outlives a session that ended by itself.
  assert.match(lib, /signedIn: async \(\) => \(hasSession\(\) \? getSessionUserId\(\) : null\)/);
  const auth = read("../contexts/AuthContext.tsx");
  assert.match(auth, /useEffect\(\(\) => startOfficePhone\(\), \[\]\);/);
  assert.match(auth, /if \(authed\) refreshOfficePhone\(\);\n\s*\}, \[authed, user\?\.id\]\);/);
  // The town in this session's profile: picked in the town gate, or changed by the office.
  const gates = read("../contexts/DriverGateContext.tsx");
  assert.match(gates, /const town = profileData\?\.driverProfile\?\.municipality;\n\s*useEffect\(\(\) => \{\n\s*if \(town !== undefined\) setOfficePhoneTown\(town\);\n\s*\}, \[town\]\);/);
  // Both driver apps.
  assert.doesNotMatch(lib, /APP_VARIANT/);
});

test("wiring: every deliberate sign-out forgets the number; a session that ended by itself does not", () => {
  const session = read("./session.ts");
  const clear = session.slice(session.indexOf("export async function clearSession("), session.indexOf("export function hasSession("));
  const [deliberate, expired] = clear.split("} else {");
  assert.match(deliberate, /await forgetOfficePhone\(\);/);
  assert.doesNotMatch(expired, /forgetOfficePhone/);
});

test("wiring: SOS never waits for the number", () => {
  for (const p of ["../contexts/SosContext.tsx", "./sos-core.ts", "./sos-engine.ts", "./sos-outbox.ts"]) {
    assert.doesNotMatch(read(p), /office-phone/, p);
  }
  for (const p of ["../components/SosScreen.tsx", "../components/SosNotSentCard.tsx", "../components/NotAssignedView.tsx"]) {
    assert.match(read(p), /const officePhone = useOfficePhone\(\);/, p);
  }
});

test("the number is no longer a build setting", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const found: string[] = [];
  const check = (p: string) => {
    if (/SUPPORT_PHONE/.test(readFileSync(join(root, p), "utf8"))) found.push(p);
  };
  const walk = (dir: string) => {
    for (const name of readdirSync(join(root, dir))) {
      const p = `${dir}/${name}`;
      if (statSync(join(root, p)).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(name) && name !== "office-phone-core.test.ts") check(p);
    }
  };
  for (const d of ["app", "components", "constants", "contexts", "hooks", "lib"]) walk(d);
  for (const p of ["app.config.js", "app.json", "eas.json"]) check(p);
  assert.deepEqual(found, []);
});
