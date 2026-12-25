import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeniedPersistPath, shouldPersistQuery, LIVE_QUERY_TAG } from "./query-persist-rules";
import { OFFLINE_TEXT } from "./chat-copy";
import {
  NO_SIGNAL_BANNER,
  OFFLINE_ACTION_MESSAGE,
  SIGNAL_BACK_BANNER,
  isOfflineState,
  offlineAwareErrorMessage,
  setDeviceOffline,
} from "./offline-errors";

const q = (key: unknown[], status = "success", data?: unknown) => ({
  queryKey: key,
  state: { status, data },
});

describe("shouldPersistQuery", () => {
  it("persists allowlisted driver queries that succeeded", () => {
    for (const key of [
      ["/api/trips", { limit: 50 }],
      ["/api/trips/12"],
      ["/api/trips/12/messages"], // trip chat (Part 26): readable offline
      ["/api/analytics/earnings", { startDate: "2026-12-15" }],
      ["/api/fixed-loop/operator/runs", { date: "2026-12-15" }],
      ["/api/drivers/charging-stations", { lat: 1 }],
      ["/api/map/routes"], // road lines and stops: no people, no positions
      ["/api/public/service-map"],
    ]) {
      assert.equal(shouldPersistQuery(q(key)), true, JSON.stringify(key));
    }
  });

  it("keeps the passengers of an e-jeep trip only until the day after it, however often the app starts", () => {
    // 12:30 AM on Dec 24 in Manila.
    const now = new Date("2026-12-23T16:30:00.000Z");
    const saved = (serviceDate?: string) =>
      shouldPersistQuery(q(["/api/fixed-loop/runs/4/manifest"], "success", { run: { id: 4, serviceDate }, reservations: [] }), now);
    assert.equal(saved("2026-12-24"), true);
    assert.equal(saved("2026-12-23"), true);
    assert.equal(saved("2026-12-22"), false);
    assert.equal(saved(undefined), false);
    // An old copy is not read back either: a restore starts its day again.
    const persister = readFileSync(new URL("./query-persist.ts", import.meta.url), "utf8");
    assert.match(persister, /const queries = saved\.clientState\.queries\.filter\(\(query\) => shouldPersistQuery\(query\)\);\s*return \{ \.\.\.saved, clientState: \{ \.\.\.saved\.clientState, queries \} \};/);
  });

  it("never persists live, wallet, admin or unknown data", () => {
    for (const key of [
      ["/api/auth/profile"],
      ["/api/drivers/me"],
      ["/api/drivers/nearby", { lat: 1 }],
      ["/api/drivers/location"],
      ["/api/fixed-loop/runs/4/availability"],
      ["/api/fixed-loop/runs/4/passenger-locations"],
      // Who waits where is live only; the route is kept by itself, without counts.
      ["/api/drivers/me/etrike-route"],
      ["/api/drivers/me/etrike-route", LIVE_QUERY_TAG],
      ["/api/map/live"],
      ["/api/map/routes/7"],
      ["/api/wallet"],
      ["/api/admin/drivers/applications"],
      ["/api/admin/charging-stations"],
      ["/api/passenger/pending-rating"],
      ["/api/fixed-loop/reservations"],
      ["nearby-drivers", 1, 2],
      [],
    ]) {
      assert.equal(shouldPersistQuery(q(key)), false, JSON.stringify(key));
    }
  });

  it("never persists the live trip-offer poll or a matched (offered) trip", () => {
    assert.equal(
      shouldPersistQuery(q(["/api/trips", { limit: 10 }, LIVE_QUERY_TAG])),
      false,
    );
    assert.equal(
      shouldPersistQuery(q(["/api/trips/9"], "success", { trip: { id: 9, status: "matched" } })),
      false,
    );
    assert.equal(
      shouldPersistQuery(q(["/api/trips/9"], "success", { trip: { id: 9, status: "completed" } })),
      true,
    );
    // A list that contains a matched trip is not saved; one without is.
    assert.equal(
      shouldPersistQuery(
        q(["/api/trips", { limit: 50 }], "success", {
          trips: [{ id: 1, status: "completed" }, { id: 2, status: "matched" }],
        }),
      ),
      false,
    );
    assert.equal(
      shouldPersistQuery(
        q(["/api/trips", { limit: 50 }], "success", { trips: [{ id: 1, status: "completed" }] }),
      ),
      true,
    );
    assert.equal(
      shouldPersistQuery(q(["/api/trips", { limit: 50 }], "success", { trips: [] })),
      true,
    );
  });

  it("does not persist queries that are not successful", () => {
    assert.equal(shouldPersistQuery(q(["/api/trips"], "error")), false);
    assert.equal(shouldPersistQuery(q(["/api/trips"], "pending")), false);
  });

  it("never persists queue, SOS, walk-up or offer state", () => {
    for (const key of [
      ["/api/drivers/me/queue"],
      ["/api/drivers/me/sos/active"],
      ["/api/drivers/me/sos"],
      ["/api/drivers/me/walk-ups"],
      ["/api/drivers/me/walk-ups/open"],
      ["/api/drivers/me/offers"],
      ["/api/trips/offers"],
      ["/api/terminals/3/queue"],
      ["/api/sos/12"],
      ["/api/walk-ups/7"],
    ]) {
      assert.equal(shouldPersistQuery(q(key)), false, JSON.stringify(key));
    }
  });

  it("the deny list wins over the allowlist", () => {
    assert.equal(isDeniedPersistPath("/api/drivers/me/queue"), true);
    assert.equal(isDeniedPersistPath("/api/drivers/me"), true);
    assert.equal(isDeniedPersistPath("/api/trips/12"), false);
    assert.equal(isDeniedPersistPath("/api/fixed-loop/runs/4/manifest"), false);
  });

  it("persists the read-only earnings and work-summary reports (Part 18)", () => {
    for (const key of [
      ["/api/drivers/me/earnings", { period: "today", limit: 50 }],
      ["/api/drivers/me/earnings", { period: "custom", from: "2026-12-01", to: "2026-12-10", offset: 50, limit: 50 }],
      ["/api/drivers/me/work-summary", { period: "week" }],
    ]) {
      assert.equal(shouldPersistQuery(q(key)), true, JSON.stringify(key));
    }
    // Only those exact paths are carved out of the /drivers/me deny rule.
    for (const path of [
      "/api/drivers/me/earnings/export",
      "/api/drivers/me/earningsx",
      "/api/drivers/me/work-summary/1",
      "/api/drivers/me",
      "/api/drivers/me/queue",
    ]) {
      assert.equal(isDeniedPersistPath(path), true, path);
    }
    // The admin report stays unpersisted (admin data).
    assert.equal(shouldPersistQuery(q(["/api/admin/drivers/abc/earnings"])), false);
  });

  it("never persists driver wellness data (Part 13, Task 31)", () => {
    for (const key of [
      ["/api/drivers/me/wellness"],
      ["/api/drivers/me/wellness/leftover"], // the Trike app's yes/no check
      ["/api/drivers/me/wellness/consent"],
      ["/api/drivers/me/wellness/link"],
      ["/api/wellness/pairings"],
      ["/api/wellness/pairings/0b7c3a52-5f8e-4c1e-9a55-3c2a8f7d9e10"],
    ]) {
      assert.equal(shouldPersistQuery(q(key)), false, JSON.stringify(key));
      assert.equal(isDeniedPersistPath(key[0] as string), true, key[0] as string);
    }
  });

  it("denies the trike walk-up and terminal list paths (rule 16)", () => {
    assert.equal(isDeniedPersistPath("/api/drivers/walk-up-trips/current"), true);
    assert.equal(isDeniedPersistPath("/api/drivers/walk-up-trips"), true);
    assert.equal(isDeniedPersistPath("/api/drivers/terminals"), true);
    assert.equal(isDeniedPersistPath("/api/drivers/charging-stations"), false);
  });

  it("never persists the e-trike endpoints (live only)", () => {
    for (const path of ["/api/drivers/me/etrike-route", "/api/drivers/me/etrike-full", "/api/etrike/routes", "/api/etrike/routes/3", "/api/etrike/waits/current"]) {
      assert.equal(isDeniedPersistPath(path), true, path);
      assert.equal(shouldPersistQuery(q([path])), false, path);
    }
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

  it("returns the offline text for network failures while offline", () => {
    setDeviceOffline(true);
    const abort = new Error("aborted");
    abort.name = "AbortError";
    assert.equal(offlineAwareErrorMessage(abort), OFFLINE_ACTION_MESSAGE);
    assert.equal(
      offlineAwareErrorMessage(new TypeError("Network request failed")),
      OFFLINE_ACTION_MESSAGE,
    );
  });

  it("keeps permission and GPS errors readable while offline", () => {
    setDeviceOffline(true);
    assert.equal(
      offlineAwareErrorMessage(new Error("Location permission is required")),
      "Location permission is required",
    );
  });

  it("returns the offline text for a failed fetch even if NetInfo is unsure", () => {
    assert.equal(
      offlineAwareErrorMessage(new TypeError("Network request failed")),
      OFFLINE_ACTION_MESSAGE,
    );
  });

  it("passes server messages through when online", () => {
    assert.equal(
      offlineAwareErrorMessage({ data: { error: "Trip no longer available" } }),
      "Trip no longer available",
    );
    assert.equal(
      offlineAwareErrorMessage({ response: { data: { error: "Wrong PIN" } } }),
      "Wrong PIN",
    );
    assert.equal(offlineAwareErrorMessage(new Error("Boom")), "Boom");
  });

  it("falls back when there is nothing to say", () => {
    assert.equal(offlineAwareErrorMessage(null, "Try later"), "Try later");
    assert.equal(offlineAwareErrorMessage(undefined), "Please try again.");
  });
});

describe("the phone has no signal; only a driver is offline (release 2)", () => {
  it("uses the agreed words", () => {
    assert.equal(OFFLINE_ACTION_MESSAGE, "No signal. Try again when it's back.");
    assert.equal(NO_SIGNAL_BANNER, "No signal. Showing saved information.");
    assert.equal(SIGNAL_BACK_BANNER, "Signal is back");
    assert.equal(OFFLINE_TEXT, "No signal. Messages will send when it's back.");
  });

  it("no screen says \"You're offline\" about the phone", () => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    // This one means the C-trike driver's shift; the LGU build says "Off duty".
    const shift = ["lib/cancel-reasons.ts"];
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(join(root, dir))) {
        const p = `${dir}/${name}`;
        if (statSync(join(root, p)).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(name) && !/\.test\.ts$/.test(name)) {
          // Text on a screen, not a comment.
          if (/["'`>](You're offline|Back online)|phone is back online/.test(readFileSync(join(root, p), "utf8"))) found.push(p);
        }
      }
    };
    for (const d of ["app", "components", "contexts", "hooks", "lib"]) walk(d);
    assert.deepEqual(found.sort(), shift);
  });
});
