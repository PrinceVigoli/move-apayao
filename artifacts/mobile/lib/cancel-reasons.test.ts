import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CANCEL_DETAILS_MAX,
  CANCEL_DETAILS_MIN,
  NO_DRIVER_CANCEL_CODES,
  PASSENGER_POST_ACCEPT_REASONS,
  PASSENGER_PRE_ACCEPT_REASONS,
  RESERVATION_CANCEL_REASONS,
  cancelKeyAfter,
  cancelledTripNotice,
  classifyCancelError,
  isNoDriverCancel,
  passengerCancelBody,
  passengerCancelReady,
  passengerCancelReasons,
  uuidV4,
} from "./cancel-reasons";
import * as server from "../../api-server/src/lib/cancel-reasons";

const codes = (list: readonly { code: string }[]) => list.map((r) => r.code);

describe("passenger reason lists", () => {
  it("match Part 23 verbatim, in order", () => {
    assert.deepEqual(codes(PASSENGER_PRE_ACCEPT_REASONS), [
      "changed_mind",
      "wrong_pickup",
      "found_other_ride",
      "waited_too_long_for_match",
      "other",
    ]);
    assert.deepEqual(codes(PASSENGER_POST_ACCEPT_REASONS), [
      "changed_mind",
      "wrong_pickup",
      "found_other_ride",
      "driver_taking_too_long",
      "driver_not_moving",
      "cannot_contact_driver",
      "driver_asked_to_cancel",
      "safety_concern",
      "other",
    ]);
    assert.deepEqual(codes(RESERVATION_CANCEL_REASONS), [
      "changed_mind",
      "schedule_changed",
      "found_other_ride",
      "other",
    ]);
  });

  it("are the server's lists (lib/cancel-reasons.ts)", () => {
    assert.deepEqual(codes(PASSENGER_PRE_ACCEPT_REASONS), [...server.PASSENGER_PRE_ACCEPT_REASONS]);
    assert.deepEqual(codes(PASSENGER_POST_ACCEPT_REASONS), [...server.PASSENGER_POST_ACCEPT_REASONS]);
    assert.deepEqual(codes(RESERVATION_CANCEL_REASONS), [...server.RESERVATION_CANCEL_REASONS]);
    assert.equal(CANCEL_DETAILS_MIN, server.CANCEL_DETAILS_MIN);
    assert.equal(CANCEL_DETAILS_MAX, server.CANCEL_DETAILS_MAX);
  });

  it("every label is unique, non-empty and has no raw code", () => {
    for (const list of [PASSENGER_PRE_ACCEPT_REASONS, PASSENGER_POST_ACCEPT_REASONS, RESERVATION_CANCEL_REASONS]) {
      const labels = list.map((r) => r.label);
      assert.equal(new Set(labels).size, labels.length);
      for (const label of labels) {
        assert.ok(label.trim().length > 0);
        assert.ok(!label.includes("_"), label);
      }
    }
  });
});

describe("passengerCancelReasons (actor passenger, by stage)", () => {
  it("offers the pre-accept list on requested and matched", () => {
    assert.equal(passengerCancelReasons("requested"), PASSENGER_PRE_ACCEPT_REASONS);
    assert.equal(passengerCancelReasons("matched"), PASSENGER_PRE_ACCEPT_REASONS);
  });

  it("offers the post-accept list on accepted and arrived", () => {
    assert.equal(passengerCancelReasons("accepted"), PASSENGER_POST_ACCEPT_REASONS);
    assert.equal(passengerCancelReasons("arrived"), PASSENGER_POST_ACCEPT_REASONS);
  });

  it("offers nothing from in_progress or a final state", () => {
    for (const s of ["in_progress", "completed", "cancelled", "", null, undefined]) {
      assert.equal(passengerCancelReasons(s), null, String(s));
    }
  });

  it("agrees with the server's reasonsFor at every stage", () => {
    for (const s of ["requested", "matched", "accepted", "arrived", "in_progress", "completed", "cancelled"]) {
      const app = passengerCancelReasons(s);
      const srv = server.reasonsFor("passenger", s);
      assert.deepEqual(app ? codes(app) : null, srv ? [...srv] : null, s);
    }
  });
});

describe("passengerCancelReady", () => {
  it("needs a reason from the stage's list", () => {
    assert.deepEqual(passengerCancelReady("accepted", null, ""), { ok: false, message: null });
    assert.deepEqual(passengerCancelReady("accepted", "changed_mind", ""), { ok: true });
    // A pre-accept-only reason after accept is not offered.
    assert.equal(passengerCancelReady("accepted", "waited_too_long_for_match", "").ok, false);
    assert.equal(passengerCancelReady("requested", "driver_not_moving", "").ok, false);
  });

  it("requires 5–300 characters of details for Other, after trimming", () => {
    assert.equal(passengerCancelReady("requested", "other", "").ok, false);
    assert.equal(passengerCancelReady("requested", "other", "  abcd  ").ok, false);
    assert.equal(passengerCancelReady("requested", "other", "abcde").ok, true);
    assert.equal(passengerCancelReady("requested", "other", "x".repeat(300)).ok, true);
    const tooLong = passengerCancelReady("requested", "other", "x".repeat(301));
    assert.equal(tooLong.ok, false);
    assert.match((tooLong as { message: string }).message, /300/);
  });

  it("refuses at a stage with no cancel", () => {
    const r = passengerCancelReady("in_progress", "changed_mind", "");
    assert.equal(r.ok, false);
    assert.ok((r as { message: string | null }).message);
  });

  it("matches the server's validateCancel for a current build", () => {
    const cases: [string, string, string][] = [
      ["requested", "other", "abcd"],
      ["requested", "other", "abcde"],
      ["arrived", "safety_concern", ""],
      ["arrived", "other", "x".repeat(301)],
    ];
    for (const [stage, reason, details] of cases) {
      const srv = server.validateCancel({ actor: "passenger", stage, reason, details, legacy: false });
      assert.equal(passengerCancelReady(stage, reason, details).ok, srv.ok, `${stage}/${reason}/${details.length}`);
    }
  });
});

describe("passengerCancelBody", () => {
  it("always sends the clientRequestId", () => {
    assert.deepEqual(passengerCancelBody("changed_mind", "", "k-1"), {
      reason: "changed_mind",
      clientRequestId: "k-1",
    });
  });

  it("sends trimmed details only with Other", () => {
    assert.deepEqual(passengerCancelBody("other", "  Rain is too heavy  ", "k-2"), {
      reason: "other",
      details: "Rain is too heavy",
      clientRequestId: "k-2",
    });
    assert.deepEqual(passengerCancelBody("wrong_pickup", "left over text", "k-3"), {
      reason: "wrong_pickup",
      clientRequestId: "k-3",
    });
  });
});

describe("isNoDriverCancel", () => {
  it("accepts both sweeper codes and the legacy one", () => {
    for (const code of ["no_driver_found", "offer_timeouts_exhausted", "no_driver_available"]) {
      assert.equal(isNoDriverCancel({ status: "cancelled", cancelReasonCode: code }), true, code);
    }
    assert.deepEqual([...NO_DRIVER_CANCEL_CODES].slice(0, 2), [...server.SYSTEM_CANCEL_REASONS]);
  });

  it("falls back to the legacy cancelReason text", () => {
    assert.equal(
      isNoDriverCancel({ status: "cancelled", cancelReasonCode: null, cancelReason: "no_driver_available" }),
      true,
    );
  });

  it("is false for other reasons and for trips that aren't cancelled", () => {
    assert.equal(isNoDriverCancel({ status: "cancelled", cancelReasonCode: "changed_mind" }), false);
    assert.equal(isNoDriverCancel({ status: "cancelled", cancelReasonCode: null }), false);
    assert.equal(isNoDriverCancel({ status: "requested", cancelReasonCode: "no_driver_found" }), false);
  });
});

describe("cancelledTripNotice", () => {
  it("shows the server's neutral label", () => {
    assert.equal(
      cancelledTripNotice({ status: "cancelled", cancelReasonLabel: "Your driver cancelled — vehicle problem" }),
      "Your driver cancelled — vehicle problem",
    );
  });

  it("falls back to a plain line, and is null for live trips", () => {
    assert.equal(cancelledTripNotice({ status: "cancelled", cancelReasonLabel: null }), "This trip was cancelled.");
    assert.equal(cancelledTripNotice({ status: "accepted", cancelReasonLabel: "x" }), null);
  });
});

describe("classifyCancelError and cancelKeyAfter", () => {
  it("409 is a changed trip, with the server's code and message", () => {
    const f = classifyCancelError({
      status: 409,
      data: { error: "This trip already changed — refresh", code: "TRIP_CHANGED" },
    });
    assert.deepEqual(f, {
      kind: "changed",
      status: 409,
      code: "TRIP_CHANGED",
      message: "This trip already changed — refresh",
      remainingSeconds: null,
    });
  });

  it("400 is invalid; 403 is rejected; 5xx and network errors are unknown", () => {
    assert.equal(classifyCancelError({ status: 400, data: { error: "x" } }).kind, "invalid");
    assert.equal(classifyCancelError({ status: 403, data: null }).kind, "rejected");
    assert.equal(classifyCancelError({ status: 503, data: null }).kind, "unknown");
    assert.equal(classifyCancelError(new TypeError("Network request failed")).kind, "unknown");
    assert.equal(classifyCancelError(null).kind, "unknown");
  });

  it("keeps the key only after an unknown outcome", () => {
    assert.equal(cancelKeyAfter("k", "unknown"), "k");
    for (const outcome of ["success", "changed", "invalid", "rejected"] as const) {
      assert.equal(cancelKeyAfter("k", outcome), null, outcome);
    }
  });

  it("uuidV4 makes a v4 UUID the server accepts (8–100 characters)", () => {
    const id = uuidV4();
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.notEqual(uuidV4(), id);
  });
});
