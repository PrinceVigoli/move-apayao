import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { shouldPersistQuery } from "./query-persist-rules";
import {
  OFFLINE_ACTION_MESSAGE,
  isOfflineState,
  offlineAwareErrorMessage,
  setDeviceOffline,
} from "./offline-errors";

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
    ]) {
      assert.equal(shouldPersistQuery(q(key)), true, JSON.stringify(key));
    }
  });

  it("never persists live, wallet, admin, pending-rating or unknown data", () => {
    for (const key of [
      ["/api/drivers/nearby", { lat: 1 }],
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

  it("does not persist queries that are not successful", () => {
    assert.equal(shouldPersistQuery(q(["/api/trips"], "error")), false);
    assert.equal(shouldPersistQuery(q(["/api/trips"], "pending")), false);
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

  it("falls back when there is nothing to say", () => {
    assert.equal(offlineAwareErrorMessage(null, "Try later"), "Try later");
    assert.equal(offlineAwareErrorMessage(undefined), "Please try again.");
  });
});
