import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import type { PersistedClient } from "@tanstack/react-query-persist-client";
import { shouldPersistQuery, stripLivePositions } from "./query-persist-rules";
import {
  OFFLINE_ACTION_MESSAGE,
  answerWithin,
  gotNoReply,
  isDeviceDisconnected,
  isDeviceOffline,
  isOfflineFailure,
  mayHaveWorked,
  isOfflineState,
  offlineAwareErrorMessage,
  setDeviceOffline,
} from "./offline-errors";
import { tokenForRequest } from "./session-core";

const q = (key: unknown[], status = "success") => ({
  queryKey: key,
  state: { status },
});

describe("shouldPersistQuery", () => {
  it("persists allowlisted queries that succeeded", () => {
    for (const key of [
      ["/api/auth/profile"],
      ["/api/trips", { limit: 30 }],
      ["/api/trips/12"],
      ["/api/fixed-loop/reservations"],
      ["/api/fixed-loop/reservations/7"],
      ["/api/fixed-loop/service"],
      ["/api/fixed-loop/runs", { date: "2026-12-15" }],
      ["/api/trips/12/messages"],
      // The route lines and stops: no vehicle, driver or position.
      ["/api/map/routes"],
    ]) {
      assert.equal(shouldPersistQuery(q(key)), true, JSON.stringify(key));
    }
  });

  it("never persists live, wallet, admin, pending-rating or unknown data", () => {
    for (const key of [
      ["/api/drivers/nearby", { lat: 1 }],
      ["/api/map/live"],
      ["/api/map/live/c-trikes/abc"],
      ["/api/map/routes/1"],
      ["/api/loops"],
      ["/api/loops/3"],
      ["/api/loops/3/vehicles"],
      ["/api/etrike/routes"],
      ["/api/etrike/routes/3"],
      ["/api/etrike/waits/current"],
      ["/api/fixed-loop/runs/4/availability"],
      ["/api/fixed-loop/runs/4/passenger-locations"],
      ["/api/fixed-loop/reservations/7/passenger-avatar"],
      ["/api/wallet"],
      ["/api/admin/fare-policy"],
      ["/api/passenger/pending-rating"],
      ["/api/weather"],
      ["/api/trips/12/messages/read"],
      ["/api/trips/12/chat/ticket"],
      ["nearby-drivers", 1, 2],
      [],
    ]) {
      assert.equal(shouldPersistQuery(q(key)), false, JSON.stringify(key));
    }
  });

  it("keeps the saved copy when a later refresh got no answer", () => {
    const failed = (error: unknown) => ({ queryKey: ["/api/trips"], state: { status: "error", data: { trips: [] }, error } });
    assert.equal(shouldPersistQuery(failed(new TypeError("Network request failed"))), true);
    assert.equal(shouldPersistQuery(failed({ status: 502 })), true);
    assert.equal(shouldPersistQuery(failed({ status: 200, name: "ResponseParseError" })), true, "a Wi-Fi login page");
    for (const status of [401, 403, 404]) assert.equal(shouldPersistQuery(failed({ status })), false, String(status));
    assert.equal(shouldPersistQuery({ queryKey: ["/api/map/live"], state: { status: "error", data: {}, error: null } }), false);
  });

  it("does not persist queries that are not successful", () => {
    assert.equal(shouldPersistQuery(q(["/api/trips"], "error")), false);
    assert.equal(shouldPersistQuery(q(["/api/trips"], "pending")), false);
  });
});

describe("stripLivePositions", () => {
  const saved = (key: string, data: unknown) => ({
    queryKey: [key],
    queryHash: JSON.stringify([key]),
    state: { status: "success", data },
  });
  const client = (queries: unknown[]) =>
    ({ timestamp: 1, buster: "1.1.0", clientState: { mutations: [], queries } }) as unknown as PersistedClient;
  const service = {
    id: 1,
    name: "Pudtol–Luna loop",
    outboundStops: [{ key: "a", name: "Pudtol", lat: 18.2, lon: 121.3 }],
    location: { lat: 18.25, lon: 121.35, updatedAt: "2026-12-24T01:00:00.000Z" },
  };

  it("saves the e-jeep service without where the e-jeep is", () => {
    const out = stripLivePositions(client([saved("/api/fixed-loop/service", { service }), saved("/api/trips", { trips: [] })]));
    const [first, second] = out.clientState.queries;
    assert.deepEqual(first!.state.data, { service: { ...service, location: null } });
    assert.deepEqual(second!.state.data, { trips: [] });
    assert.equal(JSON.stringify(out).includes("18.25"), false);
  });

  it("leaves the data the open app is using untouched", () => {
    const input = client([saved("/api/fixed-loop/service", { service })]);
    stripLivePositions(input);
    assert.deepEqual(input.clientState.queries[0]!.state.data, { service });
    assert.equal(service.location.lat, 18.25);
  });

  it("saves a kept answer as a good one, without its error", () => {
    const failed = { ...saved("/api/trips", { trips: [] }), state: { status: "error", error: { message: "x" }, data: { trips: [] } } };
    const [out] = stripLivePositions(client([failed])).clientState.queries;
    assert.equal(out!.state.status, "success");
    assert.equal(out!.state.error, null);
    assert.deepEqual(out!.state.data, { trips: [] });
    assert.equal(failed.state.status, "error");
  });

  it("copes with no service and with no data", () => {
    for (const data of [{ service: null }, undefined, null]) {
      const out = stripLivePositions(client([saved("/api/fixed-loop/service", data)]));
      assert.deepEqual(out.clientState.queries[0]!.state.data, data);
    }
  });

  // query-persist.ts needs React Native, so its wiring is checked in source.
  it("runs on every save, under a new key, and the old saved copy is deleted", () => {
    const src = readFileSync(new URL("./query-persist.ts", import.meta.url), "utf8");
    assert.match(src, /key: "moveapayao\.queryCache\.v2"/);
    assert.match(src, /serialize: \(client\) => JSON\.stringify\(stripLivePositions\(client\)\)/);
    assert.match(src, /^void AsyncStorage\.removeItem\("moveapayao\.queryCache\.v1"\)/m);
    const app = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8"));
    assert.equal(app.expo.version, "1.1.0");
  });
});

describe("isOfflineState", () => {
  it("is offline when not connected or internet unreachable", () => {
    assert.equal(isOfflineState({ isConnected: false, isInternetReachable: null }), true);
    assert.equal(isOfflineState({ isConnected: true, isInternetReachable: false }), true);
  });
  it("treats null reachability as online", () => {
    assert.equal(isOfflineState({ isConnected: true, isInternetReachable: null }), false);
    assert.equal(isOfflineState({ isConnected: null, isInternetReachable: null }), false);
    assert.equal(isOfflineState({ isConnected: true, isInternetReachable: true }), false);
  });
});

describe("offlineAwareErrorMessage", () => {
  afterEach(() => setDeviceOffline(false));

  const lost = new TypeError("Network request failed");
  const answer = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

  it("a request that left the phone and got no answer may have worked; one without a connection never left", () => {
    assert.equal(mayHaveWorked(lost, false), true);
    assert.equal(mayHaveWorked(lost, true), false);
    // The signal went while it waited.
    setDeviceOffline(true, true);
    assert.equal(mayHaveWorked(lost, false), true);
    // The server did answer. 503 is its own word for "nothing was booked".
    for (const status of [400, 409, 429, 500, 503]) assert.equal(mayHaveWorked(answer(status), false), false, String(status));
    // The server went away behind the proxy, for example in a restart.
    for (const status of [502, 504]) {
      assert.equal(mayHaveWorked(answer(status), false), true, String(status));
      assert.equal(mayHaveWorked(answer(status), true), true, String(status));
    }
  });

  it("connected, but Android has not seen the internet yet: a request does leave the phone", () => {
    const state = { isConnected: true, isInternetReachable: false };
    setDeviceOffline(isOfflineState(state), state.isConnected === false);
    assert.equal(isDeviceOffline(), true);
    assert.equal(isDeviceDisconnected(), false);
    assert.equal(mayHaveWorked(lost, isDeviceDisconnected()), true);
    setDeviceOffline(true, true);
    assert.equal(isDeviceDisconnected(), true);
    setDeviceOffline(false);
    assert.equal(isDeviceDisconnected(), false);
    const network = readFileSync(new URL("./network.ts", import.meta.url), "utf8").replaceAll("\r\n", "\n");
    assert.match(network, /setDeviceOffline\(next, state\.isConnected === false\);\s*if \(next === offline\) return next;/);
    assert.equal(network.split("apply(state)").length, 3, "from the listener and from the first look");
  });

  it("an answer counts, also while Android has not seen the internet yet", () => {
    setDeviceOffline(true, false);
    for (const status of [400, 409, 500, 503]) {
      assert.equal(isOfflineFailure(answer(status)), false, String(status));
      assert.equal(gotNoReply(answer(status)), false, String(status));
    }
    const full = Object.assign(answer(409), { data: { error: "The e-jeep is full." } });
    assert.equal(offlineAwareErrorMessage(full), "The e-jeep is full.");
    assert.equal(isOfflineFailure(lost), true);
  });

  it("a request that waited for a new sign-in token in vain was not sent", async () => {
    const error = await tokenForRequest(async () => null, () => true).catch((e: unknown) => e);
    assert.equal(mayHaveWorked(error, false), false);
    assert.equal(isOfflineFailure(error), true);
    assert.equal(offlineAwareErrorMessage(error), OFFLINE_ACTION_MESSAGE);
  });

  it("no reply: no signal, a lost answer or a server that went away; a refusal is a reply", () => {
    for (const error of [lost, answer(502), answer(504)]) assert.equal(gotNoReply(error), true);
    for (const error of [answer(409), answer(503), new Error("boom"), null]) assert.equal(gotNoReply(error), false);
    setDeviceOffline(true, true);
    assert.equal(gotNoReply(new Error("boom")), true);
  });

  it("says No signal, never offline: that word is for drivers and vehicles", () => {
    assert.equal(OFFLINE_ACTION_MESSAGE, "No signal. Try again when it's back.");
    const banner = readFileSync(new URL("../components/OfflineBanner.tsx", import.meta.url), "utf8");
    assert.match(banner, /"No signal\. Showing saved information\."/);
    for (const file of ["../components/OfflineBanner.tsx", "../app/trip/[id]/chat.tsx", "./receipt-view.ts", "./chat-copy.ts"]) {
      assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), "utf8"), /You're offline/, file);
    }
  });

  it("returns the offline text while the device is offline", () => {
    setDeviceOffline(true);
    assert.equal(offlineAwareErrorMessage(new Error("HTTP 500")), OFFLINE_ACTION_MESSAGE);
  });

  it("returns the offline text for a failed fetch even if NetInfo is unsure", () => {
    assert.equal(
      offlineAwareErrorMessage(new TypeError("Network request failed")),
      OFFLINE_ACTION_MESSAGE,
    );
  });

  it("passes server messages through when online", () => {
    assert.equal(
      offlineAwareErrorMessage({ data: { error: "Run is full" } }),
      "Run is full",
    );
    assert.equal(
      offlineAwareErrorMessage({ response: { data: { error: "Too late" } } }),
      "Too late",
    );
    assert.equal(offlineAwareErrorMessage(new Error("Boom")), "Boom");
  });

  it("never shows a bare HTTP code", () => {
    assert.equal(offlineAwareErrorMessage(new Error("HTTP 502 Bad Gateway: <html>"), "Try later"), "Try later");
    const refused = Object.assign(new Error("HTTP 401 : Current password is incorrect"), {
      data: { error: "Current password is incorrect" },
      // The client keeps the raw answer here: it has no `data`.
      response: { status: 401 },
    });
    assert.equal(offlineAwareErrorMessage(refused), "Current password is incorrect");
  });

  it("never shows the server's list of what is wrong with the request", () => {
    // Some routes answer a refused form with the checker's own JSON.
    const refused = Object.assign(new Error("HTTP 400"), {
      data: { error: '[\n  {\n    "code": "too_big",\n    "path": ["description"]\n  }\n]' },
    });
    assert.equal(offlineAwareErrorMessage(refused, "Try later"), "Try later");
  });

  it("falls back when there is nothing to say", () => {
    assert.equal(offlineAwareErrorMessage(null, "Try later"), "Try later");
    assert.equal(offlineAwareErrorMessage(undefined), "Please try again.");
  });
});

describe("answerWithin", () => {
  it("gives the answer, or the request's own error", async () => {
    assert.equal(await answerWithin(Promise.resolve(68), 1000), 68);
    await assert.rejects(answerWithin(Promise.reject(new Error("HTTP 503")), 1000), /HTTP 503/);
  });

  it("no answer in time counts as no signal", async () => {
    await assert.rejects(answerWithin(new Promise(() => {}), 5), (error) => isOfflineFailure(error));
  });
});
