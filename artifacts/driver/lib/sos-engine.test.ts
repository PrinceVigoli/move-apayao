import { test } from "node:test";
import assert from "node:assert/strict";
import { SOS_STATE_KEY, closedByOffice, sosOwnerFrom, type SosFix, type SosHttpResult, type SosLocalState } from "./sos-core";
import { SOS_TOMBSTONE_KEY, createSosEngine, sosRequest, type SosRefresh } from "./sos-engine";

const T0 = 1_800_000_000_000;
const OWNER = "driver-1";
const FIX: SosFix = { lat: 18.0123, lon: 121.1234, accuracyM: 8, capturedAt: T0 - 1_000 };

interface Call {
  path: string;
  body: Record<string, unknown> | null;
  token: string;
}

/** An in-memory phone: storage, a session and a scripted server. */
function harness(opts: { owner?: string | null; token?: string | null } = {}) {
  const data = new Map<string, string>();
  const calls: Call[] = [];
  const replies: SosHttpResult[] = [];
  const refreshes: SosRefresh[] = [];
  let ids = 0;
  const env = {
    now: T0,
    owner: opts.owner === undefined ? OWNER : opts.owner,
    token: opts.token === undefined ? "tok-1" : opts.token,
    /** Another runtime writes this right after the next read returns. */
    writeAfterNextRead: null as string | null,
    onRequest: null as ((path: string) => void) | null,
  };
  const engine = createSosEngine({
    store: {
      getItem: async (k) => {
        const v = data.get(k) ?? null;
        if (k === SOS_STATE_KEY && env.writeAfterNextRead !== null) {
          data.set(k, env.writeAfterNextRead);
          env.writeAfterNextRead = null;
        }
        return v;
      },
      setItem: async (k, v) => {
        data.set(k, v);
      },
      removeItem: async (k) => {
        data.delete(k);
      },
    },
    getOwnerId: async () => env.owner,
    getToken: async () => env.token,
    refreshToken: async () => refreshes.shift() ?? { kind: "network" },
    request: async (path, body, token) => {
      calls.push({ path, body, token });
      env.onRequest?.(path);
      return replies.shift() ?? { kind: "network" };
    },
    now: () => env.now,
  });
  const stored = (): SosLocalState | null => {
    const raw = data.get(SOS_STATE_KEY);
    return raw ? (JSON.parse(raw) as SosLocalState) : null;
  };
  const mint = () => `req-${(ids += 1)}`;
  return { engine, data, calls, replies, refreshes, env, stored, mint };
}

const ok = (sos: object, status = 201): SosHttpResult => ({ kind: "ok", status, body: { sos } });
const http = (status: number, code: string | null = null, body: unknown = null): SosHttpResult => ({
  kind: "http",
  status,
  code,
  body,
});
const OPEN = { id: 41, status: "open", acknowledged: false };

test("engine: a trigger is stored before sending, then raised with its id", async () => {
  const h = harness();
  const s = await h.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: h.mint });
  assert.equal(h.stored()?.requestId, "req-1");
  assert.equal(s?.phase, "sending");
  h.replies.push(ok(OPEN));
  await h.engine.drain();
  assert.equal(h.calls[0]?.path, "/drivers/me/sos");
  assert.equal(h.calls[0]?.body?.sosRequestId, "req-1");
  assert.equal(h.stored()?.phase, "open");
  assert.equal(h.stored()?.sosId, 41);
});

test("engine: who gives the place is told what waits for it", async () => {
  const h = harness();
  const asked: string[] = [];
  await h.engine.storeNewSos({ ownerId: OWNER, fix: null, mintId: h.mint });
  h.replies.push(ok(OPEN));
  await h.engine.drain(async (step) => {
    asked.push(step);
    return null;
  });
  assert.deepEqual(asked, ["raise"], "asked once; the alert goes without a place");
  assert.equal(h.stored()?.phase, "open");
  assert.equal(h.calls[0]?.body?.lat, undefined);
  h.env.now += 15_000;
  h.replies.push(ok(OPEN));
  await h.engine.drain(async (step) => {
    asked.push(step);
    return { ...FIX, capturedAt: h.env.now };
  });
  assert.deepEqual(asked, ["raise", "location"]);
  assert.equal(h.calls[1]?.path, "/drivers/me/sos/41/location");
  assert.equal(h.calls[1]?.body?.lat, FIX.lat);
});

test("engine: no signal keeps the record and retries with the same id", async () => {
  const h = harness();
  await h.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: h.mint });
  await h.engine.drain(); // network
  assert.equal(h.stored()?.raiseFailing, true);
  h.env.now += 15_000;
  h.replies.push(ok(OPEN));
  await h.engine.drain();
  assert.deepEqual(
    h.calls.filter((c) => c.path === "/drivers/me/sos").map((c) => c.body?.sosRequestId),
    ["req-1", "req-1"],
  );
  assert.equal(h.stored()?.phase, "open");
});

test("engine I1: 401, forced refresh, resend with the same id → open", async () => {
  const h = harness();
  await h.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: h.mint });
  h.replies.push(http(401), ok(OPEN));
  h.refreshes.push({ kind: "token", token: "tok-2" });
  await h.engine.drain();
  assert.equal(h.calls.length, 2, "raise, then the same raise once more (it carried the point)");
  assert.deepEqual(
    h.calls.slice(0, 2).map((c) => [c.token, c.body?.sosRequestId]),
    [
      ["tok-1", "req-1"],
      ["tok-2", "req-1"],
    ],
  );
  assert.equal(h.stored()?.phase, "open");
});

test("engine I1: refused only when a freshly refreshed token also gets 401", async () => {
  const h = harness();
  await h.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: h.mint });
  h.replies.push(http(401), http(401));
  h.refreshes.push({ kind: "token", token: "tok-2" });
  await h.engine.drain();
  assert.equal(h.stored()?.phase, "refused");
});

test("engine I1: a refresh with no signal is 'no signal', not refused", async () => {
  const h = harness();
  await h.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: h.mint });
  h.replies.push(http(401));
  h.refreshes.push({ kind: "network" });
  await h.engine.drain();
  assert.equal(h.stored()?.phase, "sending");
  assert.equal(h.stored()?.raiseFailing, true);
});

test("engine I1/I4: a dead session keeps the unsent SOS untouched", async () => {
  const h = harness();
  await h.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: h.mint });
  const before = h.data.get(SOS_STATE_KEY);
  h.replies.push(http(401));
  h.refreshes.push({ kind: "expired" });
  await h.engine.drain();
  assert.equal(h.data.get(SOS_STATE_KEY), before);
  // The sign-in screen reads it without an owner.
  h.env.owner = null;
  assert.equal(await h.engine.readSos(), null);
  assert.equal((await h.engine.readAnyOwner())?.phase, "sending");
});

test("round 2: a cold start with a restored session loads the stored SOS and the hold works", async () => {
  // Before the restart: an SOS stored, never answered.
  const before = harness();
  await before.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: before.mint });
  // A new runtime: the owner comes from the stored session (sosOwnerFrom),
  // not from AuthContext's `user`, which a restore never sets.
  const h = harness();
  h.data.set(SOS_STATE_KEY, before.data.get(SOS_STATE_KEY)!);
  const ownerId = sosOwnerFrom({ isLoading: false, isAuthenticated: true, sessionUserId: OWNER, userId: null });
  assert.equal(ownerId, OWNER);
  assert.equal((await h.engine.readSos())?.requestId, "req-1");
  // A hold now keeps that one alert and sends it with its id.
  const held = await h.engine.storeNewSos({ ownerId: ownerId!, fix: FIX, mintId: h.mint });
  assert.equal(held?.requestId, "req-1");
  h.replies.push(ok(OPEN));
  await h.engine.drain();
  assert.equal(h.calls[0]?.body?.sosRequestId, "req-1");
  assert.equal(h.stored()?.phase, "open");
  // With nothing stored, a hold after a cold start creates and sends one.
  const fresh = harness();
  await fresh.engine.storeNewSos({ ownerId: ownerId!, fix: FIX, mintId: fresh.mint });
  fresh.replies.push(ok(OPEN));
  await fresh.engine.drain();
  assert.equal(fresh.calls[0]?.path, "/drivers/me/sos");
});

test("round 2: no token (dead session) sends nothing and keeps the SOS", async () => {
  const h = harness({ token: null });
  await h.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: h.mint });
  await h.engine.drain();
  assert.equal(h.calls.length, 0);
  assert.equal(h.stored()?.phase, "sending");
  assert.equal(h.stored()?.requestId, "req-1");
  assert.equal(h.stored()?.raiseFailing, true);
});

test("round 2: dismissing never announces 'closed'", async () => {
  const h = harness();
  const events: string[] = [];
  h.engine.subscribe((_s, e) => events.push(e));
  await h.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: h.mint });
  await h.engine.forgetAnyOwner();
  await h.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: h.mint });
  await h.engine.forgetSos(OWNER);
  assert.equal(h.stored(), null);
  assert.ok(!events.includes("closed"));
});

test("engine: never sends another account's SOS; a new trigger replaces it", async () => {
  const h = harness({ owner: "driver-2" });
  const other = harness();
  await other.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: other.mint });
  h.data.set(SOS_STATE_KEY, other.data.get(SOS_STATE_KEY)!);
  await h.engine.drain();
  assert.equal(h.calls.length, 0);
  assert.equal(await h.engine.readSos(), null);
  const mine = await h.engine.storeNewSos({ ownerId: "driver-2", fix: FIX, mintId: h.mint });
  assert.equal(mine?.ownerId, "driver-2");
});

test("engine: a second hold while one is sending keeps the one alert", async () => {
  const h = harness();
  await h.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: h.mint });
  await h.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: h.mint });
  assert.equal(h.stored()?.requestId, "req-1");
});

test("engine: cancel wins over a location in flight; cleared on a matching id", async () => {
  const h = harness();
  await h.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: h.mint });
  h.replies.push(ok(OPEN));
  await h.engine.drain(); // raise, then a location (network)
  h.env.now += 30_000;
  // Confirm "I'm safe" while the location send is out.
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const h2 = h;
  const drained = h2.engine.drain(async () => {
    await h2.engine.requestCancel(OWNER);
    release();
    return { ...FIX, capturedAt: h2.env.now };
  });
  await gate;
  await drained;
  assert.equal(h.stored()?.cancelRequested, true);
  h.replies.push(ok({ id: 41, status: "resolved" }, 200));
  await h.engine.drain();
  const cancel = h.calls.find((c) => c.path === "/drivers/me/sos/41/cancel");
  assert.ok(cancel);
  assert.equal(h.stored(), null);
  // A tombstone remembers it for late polls.
  assert.ok(h.data.get(SOS_TOMBSTONE_KEY));
});

test("engine: when an SOS closes, the app has already heard whether the driver asked for it", async () => {
  const RESOLVED = { id: 41, status: "resolved" };
  /** An open SOS, and a listener that keeps the last state as SosProvider does. */
  const start = async () => {
    const h = harness();
    const office: boolean[] = [];
    let last: SosLocalState | null = null;
    h.engine.subscribe((state, event) => {
      if (event === "closed") office.push(closedByOffice(last));
      last = state;
    });
    await h.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: h.mint });
    h.replies.push(ok(OPEN));
    await h.engine.drain();
    h.env.now += 30_000;
    return { h, office };
  };
  // The office closed it: the poll says so, or the answer to a location. Once, also when both do.
  const polled = await start();
  await polled.h.engine.applyPoll(OWNER, { sos: null, requestedAt: polled.h.env.now });
  await polled.h.engine.applyPoll(OWNER, { sos: null, requestedAt: polled.h.env.now });
  assert.deepEqual(polled.office, [true]);
  const sent = await start();
  sent.h.replies.push(http(409, "SOS_CLOSED", { sos: RESOLVED }));
  await sent.h.engine.drain(async () => ({ ...FIX, capturedAt: sent.h.env.now }));
  await sent.h.engine.applyPoll(OWNER, { sos: null, requestedAt: sent.h.env.now });
  assert.deepEqual(sent.office, [true]);
  // "I'm safe": sent by this phone, or learned from the poll before the answer came.
  const own = await start();
  await own.h.engine.requestCancel(OWNER);
  own.h.replies.push(ok(RESOLVED, 200));
  await own.h.engine.drain();
  assert.deepEqual(own.office, [false]);
  const late = await start();
  await late.h.engine.requestCancel(OWNER);
  await late.h.engine.applyPoll(OWNER, { sos: null, requestedAt: late.h.env.now });
  assert.deepEqual(late.office, [false]);
});

test("engine: a cancel answer for another id never clears this SOS", async () => {
  const h = harness();
  await h.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: h.mint });
  h.replies.push(ok(OPEN));
  await h.engine.drain();
  await h.engine.requestCancel(OWNER);
  h.replies.push(ok({ id: 99, status: "resolved" }, 200));
  await h.engine.drain();
  assert.equal(h.stored()?.sosId, 41);
  assert.equal(h.stored()?.cancelRequested, true);
});

test("engine M1: a late poll after the cancel does not reopen the SOS", async () => {
  const h = harness();
  await h.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: h.mint });
  h.replies.push(ok(OPEN));
  await h.engine.drain();
  const askedAt = h.env.now; // the poll leaves now...
  h.env.now += 1_000;
  await h.engine.requestCancel(OWNER);
  h.replies.push(ok({ id: 41, status: "resolved" }, 200));
  await h.engine.drain();
  assert.equal(h.stored(), null);
  h.env.now += 1_000; // ...and lands after the cancel.
  const applied = await h.engine.applyPoll(OWNER, { sos: OPEN, requestedAt: askedAt });
  assert.equal(applied.state, null);
  assert.equal(h.stored(), null);
});

test("sosRequest: asks the server and never rejects", async () => {
  const asked: unknown[] = [];
  const answers: (() => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>)[] = [
    async () => ({ ok: true, status: 201, json: async () => OPEN }),
    async () => ({ ok: false, status: 409, json: async () => ({ code: "SOS_CLOSED" }) }),
    async () => ({ ok: false, status: 502, json: async () => JSON.parse("<html>") }),
    async () => {
      throw new TypeError("Network request failed");
    },
  ];
  const request = sosRequest(
    (url, init) => {
      asked.push([url, init]);
      return answers.shift()!();
    },
    "https://api/",
    () => ({ "X-App": "trike" }),
  );
  assert.deepEqual(await request("/drivers/me/sos", { requestId: "r" }, "tok"), { kind: "ok", status: 201, body: OPEN });
  assert.deepEqual(asked[0], [
    "https://api/api/drivers/me/sos",
    {
      method: "POST",
      headers: { "X-App": "trike", "Content-Type": "application/json", Authorization: "Bearer tok" },
      body: '{"requestId":"r"}',
      timeoutMs: 20_000,
    },
  ]);
  const closed = { kind: "http", status: 409, code: "SOS_CLOSED", body: { code: "SOS_CLOSED" } };
  assert.deepEqual(await request("/drivers/me/sos/active", null, "tok"), closed);
  assert.equal((asked[1] as [string, { method: string }])[1].method, "GET");
  assert.deepEqual(await request("/x", {}, "tok"), { kind: "http", status: 502, code: null, body: null });
  assert.deepEqual(await request("/x", {}, "tok"), { kind: "network" });
  assert.deepEqual(await sosRequest(async () => assert.fail("no address"), "", () => ({}))("/x", {}, "tok"), { kind: "network" });
});

test("engine M2: 'I'm safe' survives a write computed before it (another runtime)", async () => {
  const h = harness();
  await h.engine.storeNewSos({ ownerId: OWNER, fix: FIX, mintId: h.mint });
  h.replies.push(ok(OPEN));
  await h.engine.drain();
  h.env.now += 30_000;
  // Another runtime confirms "I'm safe" between this runtime's read of the
  // record and its write of the location result.
  h.env.onRequest = (path) => {
    if (!path.endsWith("/location")) return;
    h.env.writeAfterNextRead = JSON.stringify({ ...h.stored()!, cancelRequested: true });
  };
  h.replies.push(ok({ id: 41, status: "open" }, 200));
  await h.engine.drain(async () => ({ ...FIX, capturedAt: h.env.now }));
  assert.ok(h.calls.some((c) => c.path === "/drivers/me/sos/41/location"));
  assert.equal(h.stored()?.cancelRequested, true);
});
