import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { privacy } from "@workspace/legal-content";
import { setDeviceOffline, OFFLINE_ACTION_MESSAGE } from "./offline-errors";
import { shouldPersistQuery } from "./query-persist-rules";
import {
  SHARE_FIRST_USE_NOTE,
  SHARE_UNAVAILABLE_MESSAGE,
  SHAREABLE,
  canShare,
  firstUseNoteKey,
  formatManilaClock,
  shareErrorMessage,
  shareExpiryLabel,
  shareMessage,
  shareUiState,
  type ShareUiInput,
} from "./trip-share";

const NOW = Date.parse("2026-12-17T06:00:00.000Z"); // 2:00 PM Manila
const LATER = "2026-12-17T07:45:00.000Z"; // 3:45 PM Manila
const PAST = "2026-12-17T05:59:00.000Z";

const base: ShareUiInput = {
  status: "accepted",
  vehicleClass: "etrike",
  tripFresh: true,
  share: { active: false, expiresAt: null },
  shareSettled: true,
  nowMs: NOW,
};
const ui = (over: Partial<ShareUiInput>) => shareUiState({ ...base, ...over });

describe("canShare", () => {
  it("allows only trike trips a driver has accepted (C1)", () => {
    assert.deepEqual([...SHAREABLE], ["accepted", "arrived", "in_progress"]);
    for (const status of SHAREABLE) {
      assert.equal(canShare(status, "etrike"), true, status);
      assert.equal(canShare(status, "ctrike"), true, status);
    }
  });

  it("refuses matched, requested, completing and finished trips", () => {
    for (const status of ["requested", "matched", "completing", "completed", "cancelled", "", null, undefined]) {
      assert.equal(canShare(status, "etrike"), false, String(status));
    }
  });

  it("refuses e-jeep and unknown classes", () => {
    for (const cls of ["ejeep", "any", null, undefined, ""]) {
      assert.equal(canShare("in_progress", cls), false, String(cls));
    }
  });
});

describe("shareUiState", () => {
  it("offers Share trip on a fresh shareable trike trip with no live link", () => {
    assert.deepEqual(ui({}), { kind: "ready" });
    assert.deepEqual(ui({ status: "in_progress", vehicleClass: "ctrike" }), { kind: "ready" });
  });

  it("is hidden for e-jeep trips and before a driver accepts", () => {
    assert.deepEqual(ui({ vehicleClass: "ejeep" }), { kind: "hidden" });
    assert.deepEqual(ui({ vehicleClass: null }), { kind: "hidden" });
    assert.deepEqual(ui({ status: "matched" }), { kind: "hidden" });
    assert.deepEqual(ui({ status: "requested" }), { kind: "hidden" });
  });

  it("waits for this session's trip status before offering Share (rule 16)", () => {
    assert.deepEqual(ui({ tripFresh: false }), { kind: "reconnect" });
  });

  it("waits for the share status so a tap can't rotate a link unknowingly", () => {
    assert.deepEqual(ui({ share: undefined, shareSettled: false }), { kind: "checking" });
  });

  it("falls back to Share trip when the share status request failed", () => {
    assert.deepEqual(ui({ share: undefined, shareSettled: true }), { kind: "ready" });
  });

  it("shows the active state with Share again while the trip is shareable", () => {
    assert.deepEqual(ui({ share: { active: true, expiresAt: LATER } }), {
      kind: "active",
      expiresAt: LATER,
      canShareAgain: true,
    });
  });

  it("does not offer Share again from saved trip data", () => {
    assert.deepEqual(ui({ tripFresh: false, share: { active: true, expiresAt: LATER } }), {
      kind: "active",
      expiresAt: LATER,
      canShareAgain: false,
    });
  });

  it("after the trip ends keeps only Stop sharing while the link is live", () => {
    for (const status of ["completed", "cancelled"]) {
      assert.deepEqual(ui({ status, share: { active: true, expiresAt: LATER } }), {
        kind: "active",
        expiresAt: LATER,
        canShareAgain: false,
      });
    }
  });

  it("hides after the trip ends once the link is gone or past its expiry", () => {
    assert.deepEqual(ui({ status: "completed" }), { kind: "hidden" });
    assert.deepEqual(ui({ status: "completed", share: { active: true, expiresAt: PAST } }), { kind: "hidden" });
    assert.deepEqual(ui({ status: "cancelled", share: undefined, shareSettled: false }), { kind: "hidden" });
  });

  it("treats a link past its expiry as gone while the trip is still on", () => {
    assert.deepEqual(ui({ share: { active: true, expiresAt: PAST } }), { kind: "ready" });
  });
});

describe("shareExpiryLabel", () => {
  it("formats Manila clock times", () => {
    assert.equal(formatManilaClock(LATER), "3:45 PM");
    assert.equal(formatManilaClock("2026-12-16T16:05:00.000Z"), "12:05 AM");
    assert.equal(formatManilaClock("2026-12-17T04:00:00.000Z"), "12:00 PM");
    assert.equal(formatManilaClock("nope"), null);
    assert.equal(formatManilaClock(null), null);
  });

  it("explains the 30-minute rule while the trip runs", () => {
    assert.equal(
      shareExpiryLabel(LATER, "in_progress"),
      "The link stops working 30 minutes after your trip ends (by 3:45 PM at the latest).",
    );
  });

  it("gives the exact end once the trip has ended", () => {
    assert.equal(shareExpiryLabel(LATER, "completed"), "The link stops working at 3:45 PM.");
  });

  it("is null without a usable time", () => {
    assert.equal(shareExpiryLabel(null, "accepted"), null);
    assert.equal(shareExpiryLabel("garbage", "accepted"), null);
  });
});

describe("copy", () => {
  it("uses the Part 21 share message and first-use note verbatim", () => {
    assert.equal(
      shareMessage("https://example.test/t/abc"),
      "Follow my MOVE Apayao trike ride live: https://example.test/t/abc",
    );
    assert.equal(
      SHARE_FIRST_USE_NOTE,
      "Anyone with this link can see your trike's location until 30 minutes after your trip ends.",
    );
  });

  it("keys the first-use flag per account", () => {
    assert.notEqual(firstUseNoteKey("a"), firstUseNoteKey("b"));
    assert.match(firstUseNoteKey("user-1"), /user-1$/);
  });

  it("the privacy notice has the Trip sharing section", () => {
    const section = privacy.sections.find((s) => s.id === "trip-sharing");
    assert.ok(section, "trip-sharing section");
    assert.equal(section.title, "Trip sharing");
  });
});

describe("shareErrorMessage", () => {
  afterEach(() => setDeviceOffline(false));

  it("shows friendly copy when the server is not set up for sharing (503)", () => {
    assert.equal(
      shareErrorMessage({ status: 503, data: { code: "SHARE_UNAVAILABLE", error: "Trip sharing is not available right now." } }),
      SHARE_UNAVAILABLE_MESSAGE,
    );
    assert.equal(shareErrorMessage({ status: 503, data: null }), SHARE_UNAVAILABLE_MESSAGE);
  });

  it("passes the server's words through for 409 and 429", () => {
    assert.equal(
      shareErrorMessage({ status: 409, data: { code: "TRIP_NOT_SHAREABLE", error: "You can share a trip once a driver is on the way." } }),
      "You can share a trip once a driver is on the way.",
    );
    assert.equal(
      shareErrorMessage({ status: 429, data: { code: "SHARE_RATE_LIMITED", error: "Too many share links. Try again later." } }),
      "Too many share links. Try again later.",
    );
  });

  it("says offline when the device is offline", () => {
    setDeviceOffline(true);
    assert.equal(shareErrorMessage(new Error("HTTP 500")), OFFLINE_ACTION_MESSAGE);
  });

  it("has a fallback", () => {
    assert.equal(shareErrorMessage(null), "Couldn't update trip sharing. Please try again.");
  });
});

describe("persisted cache", () => {
  it("never persists the share endpoints", () => {
    for (const key of [["/api/trips/12/share"], ["/api/public/trip-share/abc"]]) {
      assert.equal(shouldPersistQuery({ queryKey: key, state: { status: "success" } }), false);
    }
  });
});
