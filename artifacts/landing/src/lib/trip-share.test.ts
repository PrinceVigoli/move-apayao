import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  INITIAL_STATE,
  MAX_POLL_INTERVAL_MS,
  POLL_INTERVAL_MS,
  announcement,
  formatCoordinates,
  formatManilaTime,
  formatUpdatedAgo,
  googleMapsUrl,
  headline,
  isLocationDelayed,
  isTripSharePath,
  TOKEN_STORAGE_KEY,
  currentVehicleAge,
  nextPollDelayMs,
  nextState,
  parsePublicTripShare,
  resolveShareToken,
  parseShareToken,
  pollDelayMs,
  shouldPoll,
  vehicleAgeSeconds,
  vehicleWord,
  type PageState,
  type PublicTripShare,
} from "./trip-share.ts";

const TOKEN = "A".repeat(43);

function body(overrides: Record<string, unknown> = {}) {
  return {
    status: "on_the_way",
    statusText: "Driver on the way",
    ended: false,
    passengerFirstName: "Maria",
    driver: {
      name: "Juan C.",
      vehicleClass: "etrike",
      vehicleClassLabel: "E-Trike",
      plate: "AB 1234",
    },
    pickup: { label: "Luna Public Market", lat: 18.2, lon: 121.1 },
    dropoff: { label: "Pudtol Town Hall", lat: 18.3, lon: 121.2 },
    vehicle: { lat: 18.25, lon: 121.15, heading: 90, ageSeconds: 20 },
    updatedAt: "2026-12-15T02:10:00.000Z",
    ...overrides,
  };
}

function parsed(overrides: Record<string, unknown> = {}): PublicTripShare {
  const result = parsePublicTripShare(body(overrides));
  assert.ok(result);
  return result;
}

describe("vehicleWord", () => {
  it("writes the vehicle as the apps do, whatever word the server sends", () => {
    const driver = parsed().driver!;
    assert.equal(vehicleWord(driver), "E-trike");
    assert.equal(vehicleWord({ ...driver, vehicleClass: "ctrike", vehicleClassLabel: "C-Trike" }), "C-trike");
    assert.equal(vehicleWord({ ...driver, vehicleClass: null, vehicleClassLabel: null }), "Trike");
  });

  it("the page uses it", () => {
    const page = readFileSync(new URL("../components/TripShare.tsx", import.meta.url), "utf8");
    assert.match(page, /\{vehicleWord\(data\.driver\)\}/);
    assert.doesNotMatch(page, /vehicleClassLabel/);
  });
});

describe("parseShareToken", () => {
  it("accepts a 43 character base64url token, with or without a slash", () => {
    assert.equal(parseShareToken(`/t/${TOKEN}`), TOKEN);
    assert.equal(parseShareToken(`/t/${TOKEN}/`), TOKEN);
    assert.equal(parseShareToken(`/t/${"a-_Z9".repeat(8)}abc`), "a-_Z9".repeat(8) + "abc");
  });

  it("rejects malformed tokens and other paths", () => {
    assert.equal(parseShareToken("/t/"), null);
    assert.equal(parseShareToken("/t"), null);
    assert.equal(parseShareToken("/t/short"), null);
    assert.equal(parseShareToken(`/t/${"A".repeat(44)}`), null);
    assert.equal(parseShareToken(`/t/${"A".repeat(42)}!`), null);
    assert.equal(parseShareToken(`/t/${TOKEN}/extra`), null);
    assert.equal(parseShareToken(`/x/${TOKEN}`), null);
  });
});

describe("resolveShareToken", () => {
  function memory(initial: Record<string, string> = {}) {
    const data = { ...initial };
    return {
      data,
      getItem: (k: string) => data[k] ?? null,
      setItem: (k: string, v: string) => {
        data[k] = v;
      },
    };
  }

  it("takes the token from /t/<token> and asks to hide it behind /t/live", () => {
    const r = resolveShareToken(`/t/${TOKEN}`, memory());
    assert.deepEqual(r, { token: TOKEN, persist: true, cleanPath: "/t/live" });
    assert.ok(!r.cleanPath?.includes(TOKEN));
  });

  it("reads the token back from storage on /t/live", () => {
    const store = memory({ [TOKEN_STORAGE_KEY]: TOKEN });
    assert.deepEqual(resolveShareToken("/t/live", store), {
      token: TOKEN,
      persist: false,
      cleanPath: null,
    });
    assert.equal(resolveShareToken("/t/live/", store).token, TOKEN);
  });

  it("has no token on /t/live when storage is empty, invalid, null or throws", () => {
    assert.equal(resolveShareToken("/t/live", memory()).token, null);
    assert.equal(
      resolveShareToken("/t/live", memory({ [TOKEN_STORAGE_KEY]: "bad" })).token,
      null,
    );
    assert.equal(resolveShareToken("/t/live", null).token, null);
    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {},
    };
    assert.equal(resolveShareToken("/t/live", throwing).token, null);
  });

  it("has no token for other paths, even with a stored token", () => {
    const store = memory({ [TOKEN_STORAGE_KEY]: TOKEN });
    assert.equal(resolveShareToken("/t", store).token, null);
    assert.equal(resolveShareToken("/t/short", store).token, null);
    assert.equal(resolveShareToken("/", store).token, null);
  });
});

describe("isTripSharePath", () => {
  it("matches /t and /t/*, nothing else", () => {
    assert.equal(isTripSharePath("/t"), true);
    assert.equal(isTripSharePath(`/t/${TOKEN}`), true);
    assert.equal(isTripSharePath("/terms"), false);
    assert.equal(isTripSharePath("/"), false);
  });
});

describe("parsePublicTripShare", () => {
  it("maps a full body", () => {
    const data = parsed();
    assert.equal(data.status, "on_the_way");
    assert.equal(data.driver?.plate, "AB 1234");
    assert.deepEqual(data.vehicle, {
      lat: 18.25,
      lon: 121.15,
      heading: 90,
      ageSeconds: 20,
    });
  });

  it("rejects non-objects and unknown statuses", () => {
    assert.equal(parsePublicTripShare(null), null);
    assert.equal(parsePublicTripShare("x"), null);
    assert.equal(parsePublicTripShare(body({ status: "teleporting" })), null);
    assert.equal(parsePublicTripShare({}), null);
  });

  it("tolerates null driver, null vehicle and null place fields", () => {
    const data = parsed({
      driver: null,
      vehicle: null,
      pickup: { label: null, lat: null, lon: null },
    });
    assert.equal(data.driver, null);
    assert.equal(data.vehicle, null);
    assert.equal(data.pickup.lat, null);
  });

  it("drops a vehicle with a bad shape", () => {
    assert.equal(parsed({ vehicle: { lat: "x", lon: 1, ageSeconds: 1 } }).vehicle, null);
  });

  it("never keeps a vehicle once the trip has ended", () => {
    const done = parsed({ status: "completed", ended: true });
    assert.equal(done.vehicle, null);
    const cancelled = parsed({ status: "cancelled" });
    assert.equal(cancelled.vehicle, null);
    assert.equal(cancelled.ended, true);
  });

  it("falls back to the standard status text", () => {
    assert.equal(parsed({ statusText: "" }).statusText, "Driver on the way");
    assert.equal(
      parsed({ status: "finding_driver", statusText: undefined }).statusText,
      "Finding a driver",
    );
  });
});

describe("nextState and polling", () => {
  const live = nextState(INITIAL_STATE, { kind: "ok", data: parsed() }, 1000);

  it("starts loading and polls", () => {
    assert.equal(INITIAL_STATE.phase, "loading");
    assert.equal(shouldPoll(INITIAL_STATE), true);
  });

  it("an active trip is live and keeps polling", () => {
    assert.equal(live.phase, "live");
    assert.equal(live.receivedAt, 1000);
    assert.equal(shouldPoll(live), true);
  });

  it("arrived and in progress are live too", () => {
    for (const status of ["arrived", "on_trip", "finding_driver"]) {
      const s = nextState(live, { kind: "ok", data: parsed({ status }) }, 2000);
      assert.equal(s.phase, "live", status);
      assert.equal(shouldPoll(s), true, status);
    }
  });

  it("completed and cancelled end the trip and stop polling", () => {
    for (const status of ["completed", "cancelled"]) {
      const s = nextState(
        live,
        { kind: "ok", data: parsed({ status, ended: true }) },
        2000,
      );
      assert.equal(s.phase, "ended", status);
      assert.equal(shouldPoll(s), false, status);
      assert.equal(s.data?.vehicle, null, status);
    }
  });

  it("a 404 stops polling and drops the last position", () => {
    const s = nextState(live, { kind: "gone" }, 3000);
    assert.equal(s.phase, "gone");
    assert.equal(s.data, null);
    assert.equal(shouldPoll(s), false);
  });

  it("a failed first load retries once, then shows the error and stops", () => {
    const first = nextState(INITIAL_STATE, { kind: "error" }, 1000);
    assert.equal(first.phase, "loading");
    assert.equal(shouldPoll(first), true);
    assert.equal(nextPollDelayMs(first), 3000);
    const second = nextState(first, { kind: "error" }, 4000);
    assert.equal(second.phase, "error");
    assert.equal(second.failures, 2);
    assert.equal(shouldPoll(second), false);
  });

  it("an error after good data keeps the data, keeps polling, counts failures", () => {
    const s1 = nextState(live, { kind: "error" }, 2000);
    assert.equal(s1.phase, "live");
    assert.equal(s1.data, live.data);
    assert.equal(s1.receivedAt, 1000);
    assert.equal(s1.failures, 1);
    assert.equal(shouldPoll(s1), true);
    const s2 = nextState(s1, { kind: "error" }, 3000);
    assert.equal(s2.failures, 2);
    const recovered = nextState(s2, { kind: "ok", data: parsed() }, 4000);
    assert.equal(recovered.failures, 0);
  });

  it("an error on an ended trip does not restart polling", () => {
    const ended: PageState = nextState(
      live,
      { kind: "ok", data: parsed({ status: "completed", ended: true }) },
      2000,
    );
    const s = nextState(ended, { kind: "error" }, 3000);
    assert.equal(s.phase, "ended");
    assert.equal(shouldPoll(s), false);
  });
});

describe("pollDelayMs", () => {
  it("is 10 s normally and backs off to a 60 s cap", () => {
    assert.equal(pollDelayMs(0), POLL_INTERVAL_MS);
    assert.equal(pollDelayMs(1), 20_000);
    assert.equal(pollDelayMs(2), 40_000);
    assert.equal(pollDelayMs(3), MAX_POLL_INTERVAL_MS);
    assert.equal(pollDelayMs(50), MAX_POLL_INTERVAL_MS);
    assert.equal(pollDelayMs(-1), POLL_INTERVAL_MS);
  });
});

describe("location age", () => {
  it("adds the time since the response arrived", () => {
    assert.equal(vehicleAgeSeconds(20, 1000, 1000), 20);
    assert.equal(vehicleAgeSeconds(20, 1000, 8500), 27);
    assert.equal(vehicleAgeSeconds(20, 5000, 1000), 20);
  });

  it("flags a position older than 2 minutes", () => {
    assert.equal(isLocationDelayed(120), false);
    assert.equal(isLocationDelayed(121), true);
    assert.equal(isLocationDelayed(0), false);
  });

  it("formats the age in seconds then minutes", () => {
    assert.equal(formatUpdatedAgo(0), "Updated 0 s ago");
    assert.equal(formatUpdatedAgo(12.9), "Updated 12 s ago");
    assert.equal(formatUpdatedAgo(59), "Updated 59 s ago");
    assert.equal(formatUpdatedAgo(60), "Updated 1 min ago");
    assert.equal(formatUpdatedAgo(185), "Updated 3 min ago");
    assert.equal(formatUpdatedAgo(-4), "Updated 0 s ago");
  });
});

describe("unknown vehicle age (ageSeconds null)", () => {
  it("keeps the vehicle and treats the location as delayed", () => {
    const data = parsed({
      vehicle: { lat: 18.25, lon: 121.15, heading: null, ageSeconds: null },
    });
    assert.deepEqual(data.vehicle, {
      lat: 18.25,
      lon: 121.15,
      heading: null,
      ageSeconds: null,
    });
    const age = currentVehicleAge(data.vehicle!.ageSeconds, 1000, 9000);
    assert.equal(age, null);
    assert.equal(isLocationDelayed(age), true);
    assert.match(announcement(data, isLocationDelayed(age)), /Location may be delayed/);
  });

  it("still drops a vehicle with no coordinates, and keeps known ages normal", () => {
    assert.equal(parsed({ vehicle: { lat: 1, ageSeconds: null } }).vehicle, null);
    assert.equal(currentVehicleAge(20, 1000, 8500), 27);
    assert.equal(isLocationDelayed(27), false);
  });
});

describe("formatManilaTime", () => {
  it("uses Asia/Manila (UTC+8), not the viewer's zone", () => {
    assert.equal(formatManilaTime("2026-12-15T02:10:00.000Z"), "10:10 AM");
    assert.equal(formatManilaTime("2026-12-15T15:59:00.000Z"), "11:59 PM");
    assert.equal(formatManilaTime("2026-12-15T16:05:00.000Z"), "12:05 AM");
  });

  it("returns empty text for missing or invalid input", () => {
    assert.equal(formatManilaTime(null), "");
    assert.equal(formatManilaTime("nope"), "");
  });
});

describe("text helpers", () => {
  it("builds the Google Maps link and coordinates note", () => {
    assert.equal(
      googleMapsUrl(18.25, 121.15),
      "https://www.google.com/maps/search/?api=1&query=18.25,121.15",
    );
    assert.equal(formatCoordinates(18.25, 121.15), "18.25000, 121.15000");
  });

  it("builds the headline with a fallback", () => {
    assert.equal(headline("Maria"), "Maria is riding with MOVE Apayao");
    assert.equal(headline(" "), "A passenger is riding with MOVE Apayao");
    assert.equal(headline(null), "A passenger is riding with MOVE Apayao");
  });

  it("announces only status and the delayed warning, never the age", () => {
    const data = parsed();
    assert.equal(announcement(data, false), "Driver on the way");
    assert.match(announcement(data, true), /^Driver on the way\. Location may be delayed/);
    assert.equal(announcement(null, false), "");
    assert.equal(announcement(data, false), announcement(parsed({ updatedAt: "2026-12-15T03:00:00.000Z" }), false));
  });
});
