import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CANCEL_DETAILS_MAX,
  CANCEL_DETAILS_MIN,
  DRIVER_CANCEL_REASONS,
  NO_SHOW_RADIUS_M,
  NO_SHOW_WAIT_MS,
  RESERVATION_REASON_LABELS,
  cancelKeyAfter,
  cancelTakesDriverOffline,
  cancelledTripNotice,
  classifyCancelError,
  distanceMeters,
  driverCanCancel,
  driverCancelBody,
  driverCancelReady,
  driverCancelReasons,
  driverOfflineAlert,
  formatCountdown,
  noShowDisplay,
  noShowDistanceHint,
  reservationCancelNote,
} from "./cancel-reasons";
import * as server from "../../api-server/src/lib/cancel-reasons";

const ARRIVED = "2026-12-17T08:00:00.000Z";
const arrivedMs = Date.parse(ARRIVED);
const arrivedTrip = { status: "arrived", arrivedAt: ARRIVED };
const ready = noShowDisplay(arrivedTrip, arrivedMs + NO_SHOW_WAIT_MS);

describe("driver reason list", () => {
  it("matches Part 23 verbatim, in order, and the server's list", () => {
    const codes = DRIVER_CANCEL_REASONS.map((r) => r.code);
    assert.deepEqual(codes, [
      "passenger_no_show",
      "passenger_asked_to_cancel",
      "cannot_reach_pickup",
      "vehicle_problem",
      "unsafe_passenger",
      "wrong_pickup_location",
      "driver_emergency",
      "other",
    ]);
    assert.deepEqual(codes, [...server.DRIVER_CANCEL_REASONS]);
    assert.equal(NO_SHOW_WAIT_MS, server.NO_SHOW_WAIT_MS);
    assert.equal(NO_SHOW_RADIUS_M, server.NO_SHOW_RADIUS_M);
    assert.equal(CANCEL_DETAILS_MIN, server.CANCEL_DETAILS_MIN);
    assert.equal(CANCEL_DETAILS_MAX, server.CANCEL_DETAILS_MAX);
  });

  it("warns on exactly the reasons that take the driver offline", () => {
    const offline = DRIVER_CANCEL_REASONS.filter((r) => "hint" in r && /offline/.test(r.hint)).map((r) => r.code);
    const serverOffline = server.DRIVER_CANCEL_REASONS.filter(
      (code) => server.cancelSideEffects("driver", code, "arrived").goOffline,
    );
    assert.deepEqual(offline, serverOffline);
  });

  it("labels are unique and carry no raw codes", () => {
    const labels = DRIVER_CANCEL_REASONS.map((r) => r.label);
    assert.equal(new Set(labels).size, labels.length);
    for (const l of labels) assert.ok(!l.includes("_"), l);
  });
});

describe("driverCancelReasons (actor driver, by stage)", () => {
  it("is offered on accepted and arrived only; matched is a decline", () => {
    assert.equal(driverCancelReasons("accepted"), DRIVER_CANCEL_REASONS);
    assert.equal(driverCancelReasons("arrived"), DRIVER_CANCEL_REASONS);
    for (const s of ["requested", "matched", "in_progress", "completed", "cancelled", null, undefined]) {
      assert.equal(driverCancelReasons(s), null, String(s));
      assert.equal(driverCanCancel(s), false);
    }
  });

  it("agrees with the server's reasonsFor at every stage", () => {
    for (const s of ["requested", "matched", "accepted", "arrived", "in_progress", "completed", "cancelled"]) {
      const app = driverCancelReasons(s);
      const srv = server.reasonsFor("driver", s);
      assert.deepEqual(app ? app.map((r) => r.code) : null, srv ? [...srv] : null, s);
    }
  });
});

describe("noShowDisplay", () => {
  it("is not available before arriving", () => {
    assert.equal(noShowDisplay({ status: "accepted", arrivedAt: null }, arrivedMs).kind, "not_arrived");
    assert.equal(noShowDisplay({ status: "arrived", arrivedAt: null }, arrivedMs).kind, "not_arrived");
  });

  it("counts down from the server's arrivedAt: 4:59 waits 1 s, 5:00 is ready", () => {
    const at459 = noShowDisplay(arrivedTrip, arrivedMs + NO_SHOW_WAIT_MS - 1000);
    assert.equal(at459.kind, "waiting");
    assert.equal((at459 as { remainingSeconds: number }).remainingSeconds, 1);
    assert.equal((at459 as { countdown: string }).countdown, "0:01");
    assert.equal(ready.kind, "ready");
  });

  it("rounds the remaining time up and shows it in the hint", () => {
    const d = noShowDisplay(arrivedTrip, arrivedMs + 55_500);
    assert.equal((d as { remainingSeconds: number }).remainingSeconds, 245);
    assert.match(d.hint, /Available in 4:05/);
  });

  it("never shows more than the 5 minutes: a clock that runs behind, or one read before the arrival", () => {
    for (const early of [1_000, 12_000, 10 * 60_000]) {
      for (const seenAt of [null, arrivedMs]) {
        const d = noShowDisplay(arrivedTrip, arrivedMs - early, null, seenAt);
        assert.equal((d as { countdown: string }).countdown, "5:00", `${early} ${seenAt}`);
        assert.match(d.hint, /Available in 5:00/);
      }
    }
  });

  it("follows the server's remainingSeconds over the device clock", () => {
    // Device clock says 6 minutes passed; the server said 30 s remain.
    const now = arrivedMs + 6 * 60_000;
    const d = noShowDisplay(arrivedTrip, now, now + 30_000);
    assert.equal(d.kind, "waiting");
    assert.equal((d as { remainingSeconds: number }).remainingSeconds, 30);
    assert.equal(noShowDisplay(arrivedTrip, now + 30_000, now + 30_000).kind, "ready");
  });

  it("agrees with the server's canCancelAsNoShow wait at 4:59 and 5:00", () => {
    const pickup = { pickupLat: 18.0, pickupLon: 121.0 };
    for (const waited of [NO_SHOW_WAIT_MS - 1000, NO_SHOW_WAIT_MS]) {
      const now = arrivedMs + waited;
      const srv = server.canCancelAsNoShow(
        { status: "arrived", arrivedAt: new Date(ARRIVED), ...pickup },
        { lat: 18.0, lon: 121.0, capturedAt: new Date(now) },
        new Date(now),
      );
      assert.equal(noShowDisplay(arrivedTrip, now).kind === "ready", srv.ok, String(waited));
    }
  });

  it("formatCountdown", () => {
    assert.equal(formatCountdown(300), "5:00");
    assert.equal(formatCountdown(61), "1:01");
    assert.equal(formatCountdown(0), "0:00");
    assert.equal(formatCountdown(-4), "0:00");
  });
});

describe("noShowDistanceHint (display only)", () => {
  const pickup = { lat: 18.0, lon: 121.0 };
  // ~1.11 m per 0.00001 degree of latitude.
  const north = (m: number) => ({ lat: 18.0 + m / 111_195, lon: 121.0 });

  it("is silent within 150 m and without a fix", () => {
    assert.equal(noShowDistanceHint(north(149), pickup), null);
    assert.equal(noShowDistanceHint(null, pickup), null);
  });

  it("warns beyond 150 m with the rounded distance", () => {
    const hint = noShowDistanceHint(north(151), pickup);
    assert.ok(hint);
    assert.match(hint!, /about 151 m/);
  });

  it("matches the server's distance to the metre", () => {
    const p = north(400);
    const srv = server.canCancelAsNoShow(
      { status: "arrived", arrivedAt: new Date(0), pickupLat: pickup.lat, pickupLon: pickup.lon },
      { ...p, capturedAt: new Date(10 * 60_000) },
      new Date(10 * 60_000),
    );
    assert.equal(srv.ok, false);
    assert.equal(Math.round(distanceMeters(p, pickup)), Math.round((srv as { distanceM: number }).distanceM));
  });
});

describe("driverCancelReady", () => {
  it("needs accepted or arrived and a listed reason", () => {
    assert.equal(driverCancelReady("matched", "vehicle_problem", "", ready).ok, false);
    assert.equal(driverCancelReady("in_progress", "vehicle_problem", "", ready).ok, false);
    assert.deepEqual(driverCancelReady("accepted", null, "", ready), { ok: false, message: null });
    assert.deepEqual(driverCancelReady("accepted", "vehicle_problem", "", ready), { ok: true });
  });

  it("keeps the no-show reason disabled with the hint until the wait is over", () => {
    const waiting = noShowDisplay(arrivedTrip, arrivedMs + 60_000);
    const r = driverCancelReady("arrived", "passenger_no_show", "", waiting);
    assert.equal(r.ok, false);
    assert.match((r as { message: string }).message, /Available in 4:00/);
    assert.equal(driverCancelReady("arrived", "passenger_no_show", "", ready).ok, true);
    const accepted = noShowDisplay({ status: "accepted" }, arrivedMs);
    assert.equal(driverCancelReady("accepted", "passenger_no_show", "", accepted).ok, false);
  });

  it("requires 5–300 characters of details for Other", () => {
    assert.equal(driverCancelReady("accepted", "other", " abcd ", ready).ok, false);
    assert.equal(driverCancelReady("accepted", "other", "abcde", ready).ok, true);
    assert.equal(driverCancelReady("accepted", "other", "x".repeat(301), ready).ok, false);
    for (const details of ["abcd", "abcde"]) {
      const srv = server.validateCancel({ actor: "driver", stage: "accepted", reason: "other", details, legacy: false });
      assert.equal(driverCancelReady("accepted", "other", details, ready).ok, srv.ok);
    }
  });

  it("says in one short line what Other still needs: two lines take the room of the text field", () => {
    assert.deepEqual(driverCancelReady("accepted", "other", "abcd", ready), { ok: false, message: "At least 5 characters." });
  });

  it("driverCancelBody always carries the clientRequestId; details only with Other", () => {
    assert.deepEqual(driverCancelBody("vehicle_problem", "flat", "k"), { reason: "vehicle_problem", clientRequestId: "k" });
    assert.deepEqual(driverCancelBody("other", " Road closed by police ", "k"), {
      reason: "other",
      details: "Road closed by police",
      clientRequestId: "k",
    });
  });
});

describe("cancelTakesDriverOffline (review I1)", () => {
  const cancelled = (role: string | null, code: string | null) => ({
    status: "cancelled",
    cancelledByRole: role,
    cancelReasonCode: code,
  });

  it("agrees with the server's cancelSideEffects goOffline for every actor and reason", () => {
    const actors = ["passenger", "driver", "admin", "system"] as const;
    const allCodes = [
      ...server.PASSENGER_CANCEL_REASONS,
      ...server.DRIVER_CANCEL_REASONS,
      ...server.ADMIN_CANCEL_REASONS,
      ...server.SYSTEM_CANCEL_REASONS,
    ];
    for (const actor of actors) {
      for (const code of allCodes) {
        for (const stage of ["accepted", "arrived"]) {
          assert.equal(
            cancelTakesDriverOffline(cancelled(actor, code)),
            server.cancelSideEffects(actor, code, stage).goOffline,
            `${actor}/${code}/${stage}`,
          );
        }
      }
    }
  });

  it("is false for a trip that isn't cancelled, or with the code hidden", () => {
    assert.equal(cancelTakesDriverOffline({ ...cancelled("driver", "vehicle_problem"), status: "arrived" }), false);
    assert.equal(cancelTakesDriverOffline(cancelled("driver", null)), false);
    assert.equal(cancelTakesDriverOffline(cancelled(null, "driver_emergency")), false);
  });
});

describe("noShowDisplay with a slow device clock (review M1)", () => {
  it("opens no later than 5 minutes after this session first saw arrived", () => {
    // The device clock is 2 minutes slow: by its time, arrivedAt is 2 minutes
    // in the future when first seen.
    const seenAt = arrivedMs - 2 * 60_000;
    const d = noShowDisplay(arrivedTrip, seenAt + NO_SHOW_WAIT_MS, null, seenAt);
    assert.equal(d.kind, "ready");
    // Without the bound it would still be waiting.
    assert.equal(noShowDisplay(arrivedTrip, seenAt + NO_SHOW_WAIT_MS).kind, "waiting");
  });

  it("a late first sight never delays it past the server-time bound", () => {
    const seenAt = arrivedMs + 4 * 60_000;
    assert.equal(noShowDisplay(arrivedTrip, arrivedMs + NO_SHOW_WAIT_MS, null, seenAt).kind, "ready");
  });

  it("the server's remainingSeconds still wins", () => {
    const now = arrivedMs + 10 * 60_000;
    assert.equal(noShowDisplay(arrivedTrip, now, now + 20_000, arrivedMs).kind, "waiting");
  });
});

describe("what the driver sees", () => {
  it("shows only the server's neutral label for a cancelled trip", () => {
    assert.equal(
      cancelledTripNotice({ status: "cancelled", cancelReasonLabel: "The passenger cancelled the trip" }),
      "The passenger cancelled the trip",
    );
    assert.equal(cancelledTripNotice({ status: "cancelled" }), "This trip was cancelled.");
    assert.equal(cancelledTripNotice({ status: "arrived", cancelReasonLabel: "x" }), null);
  });

  it("a cancel that ended the shift: the trip is cancelled first, then what being offline means", () => {
    const title = "Trip cancelled";
    const ours = { title, message: "You're offline now, so no new rides come. Go online when you're ready." };
    assert.deepEqual(driverOfflineAlert({ notice: server.DRIVER_OFFLINE_NOTICE }), ours);
    // A replay carries no sentence.
    assert.deepEqual(driverOfflineAlert({}), ours);
    // The page read the cancelled trip before the answer came, or the answer is lost.
    assert.deepEqual(driverOfflineAlert(null), ours);
    // Anything else the server says is said.
    const other = "Bring your papers to the MOVE office.";
    assert.deepEqual(driverOfflineAlert({ notice: other }), { title, message: other });
  });

  it("that box follows only the driver's own cancel, never the passenger's or the office's", () => {
    const page = readFileSync(new URL("../app/trip/[id].tsx", import.meta.url), "utf8");
    // The answer to this driver's cancel; or the trip, read while that cancel is out or its end is not known.
    // cancelTakesDriverOffline is false for everybody else's cancel, whatever its reason (its own test above).
    assert.match(
      page,
      /if \(res\.driverOffline \|\| \(res\.idempotentReplay && cancelTakesDriverOffline\(res\.trip\)\)\) \{\s*await reflectServerOffline\(res\);/,
    );
    assert.match(
      page,
      /if \(\(cancelInFlight\.current \|\| cancelOutcomeUnknown\.current\) && sessionTrip && cancelTakesDriverOffline\(sessionTrip\)\) \{\s*void reflectServerOffline\(null\);/,
    );
    assert.equal(page.match(/reflectServerOffline\(/g)?.length, 2);
    assert.match(page, /const \{ title, message \} = driverOfflineAlert\(answer\);\s*Alert\.alert\(title, message\);/);
  });

  it("labels every reservation reason on the manifest", () => {
    assert.deepEqual(Object.keys(RESERVATION_REASON_LABELS), [...server.RESERVATION_CANCEL_REASONS]);
    assert.equal(
      reservationCancelNote({ status: "cancelled", cancelReasonCode: "schedule_changed" }),
      "Passenger: schedule changed",
    );
    assert.equal(reservationCancelNote({ status: "cancelled", cancelReasonCode: null }), null);
    assert.equal(reservationCancelNote({ status: "confirmed", cancelReasonCode: "other" }), null);
    assert.equal(reservationCancelNote({ status: "cancelled", cancelReasonCode: "bogus" }), null);
  });
});

describe("classifyCancelError and cancelKeyAfter", () => {
  it("reads a no-show wait refusal", () => {
    const f = classifyCancelError({
      status: 409,
      data: { error: "Wait 5 minutes", code: "NO_SHOW_WAIT", remainingSeconds: 42.2 },
    });
    assert.equal(f.kind, "changed");
    assert.equal(f.code, "NO_SHOW_WAIT");
    assert.equal(f.remainingSeconds, 43);
  });

  it("classifies statuses", () => {
    assert.equal(classifyCancelError({ status: 400, data: {} }).kind, "invalid");
    assert.equal(classifyCancelError({ status: 404, data: {} }).kind, "rejected");
    assert.equal(classifyCancelError({ status: 500 }).kind, "unknown");
    assert.equal(classifyCancelError(new TypeError("Network request failed")).kind, "unknown");
  });

  it("keeps the key only after an unknown outcome", () => {
    assert.equal(cancelKeyAfter("k", "unknown"), "k");
    assert.equal(cancelKeyAfter("k", "success"), null);
    assert.equal(cancelKeyAfter("k", "changed"), null);
  });
});
