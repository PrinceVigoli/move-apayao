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
  TERMINAL,
  createSingleFlight,
  nextTripConfirmed,
  tripStatusConfirmed,
  type ShareUiInput,
} from "./trip-share";
// The server's one home for status sets (rule 2): the mobile copy must match.
import {
  SHAREABLE as SERVER_SHAREABLE,
  TERMINAL as SERVER_TERMINAL,
  POSITION_VISIBLE as SERVER_POSITION_VISIBLE,
} from "../../api-server/src/lib/trip-status";

const LATER = "2026-12-17T07:45:00.000Z"; // 3:45 PM Manila
const PAST = "2026-12-17T05:59:00.000Z";

const base: ShareUiInput = {
  status: "accepted",
  vehicleClass: "etrike",
  tripFresh: true,
  share: { active: false, expiresAt: null },
  shareQuery: "success",
};
const ui = (over: Partial<ShareUiInput>) => shareUiState({ ...base, ...over });

describe("status sets", () => {
  it("match the server's lib/trip-status.ts (rule 2)", () => {
    assert.deepEqual([...SHAREABLE], [...SERVER_SHAREABLE]);
    assert.deepEqual([...TERMINAL], [...SERVER_TERMINAL]);
  });
});

describe("trip status confirmed this session (rule 16)", () => {
  const restored = { isFetchedAfterMount: false, isSuccess: true };
  const fetched = { isFetchedAfterMount: true, isSuccess: true };
  // TanStack v5: a failed fetch sets isFetchedAfterMount but not isSuccess,
  // and data is still the copy restored from disk.
  const failed = { isFetchedAfterMount: true, isSuccess: false };

  it("restored data alone, or with a failed refetch, never confirms", () => {
    assert.equal(nextTripConfirmed(false, restored, true), false);
    assert.equal(nextTripConfirmed(false, failed, true), false);
    assert.equal(tripStatusConfirmed(false, null), false);
  });

  it("a successful fetch this session confirms and stays latched after a failed refetch", () => {
    let latched = nextTripConfirmed(false, fetched, true);
    assert.equal(latched, true);
    latched = nextTripConfirmed(latched, failed, true);
    assert.equal(latched, true);
    assert.equal(tripStatusConfirmed(latched, null), true);
  });

  it("a live SSE status confirms on its own", () => {
    assert.equal(tripStatusConfirmed(false, "arrived"), true);
    assert.equal(tripStatusConfirmed(false, ""), false);
  });

  it("disabling resets the latch", () => {
    assert.equal(nextTripConfirmed(true, fetched, false), false);
  });
});

describe("createSingleFlight (rule 7)", () => {
  it("drops a second call while the first is pending", async () => {
    const changes: boolean[] = [];
    const flight = createSingleFlight((b) => changes.push(b));
    let release!: () => void;
    let runs = 0;
    const first = flight.run(async () => {
      runs++;
      await new Promise<void>((r) => (release = r));
    });
    assert.equal(flight.isBusy(), true);
    assert.equal(await flight.run(async () => void runs++), false);
    release();
    assert.equal(await first, true);
    assert.equal(runs, 1);
    assert.equal(flight.isBusy(), false);
    assert.deepEqual(changes, [true, false]);
  });

  it("frees the key after a failure", async () => {
    const flight = createSingleFlight();
    await assert.rejects(flight.run(async () => { throw new Error("x"); }));
    assert.equal(flight.isBusy(), false);
    assert.equal(await flight.run(async () => undefined), true);
  });
});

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
    assert.deepEqual(ui({ share: undefined, shareQuery: "pending" }), { kind: "checking" });
  });

  it("asks to reconnect when the share status is paused offline", () => {
    assert.deepEqual(ui({ share: undefined, shareQuery: "paused" }), { kind: "reconnect" });
  });

  it("does not fall back to plain Share trip when the share status failed (M-1)", () => {
    assert.deepEqual(ui({ share: undefined, shareQuery: "error" }), { kind: "unknown", canShareAgain: true });
  });

  it("after the trip ends, a failed share status still offers Retry (a link may be live)", () => {
    assert.deepEqual(ui({ status: "completed", share: undefined, shareQuery: "error" }), {
      kind: "unknown",
      canShareAgain: false,
    });
  });

  it("uses this session's last good share status even if a refetch failed", () => {
    assert.deepEqual(ui({ shareQuery: "error" }), { kind: "ready" });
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

  it("hides after the trip ends once the server says the link is gone", () => {
    assert.deepEqual(ui({ status: "completed" }), { kind: "hidden" });
    assert.deepEqual(ui({ status: "cancelled", share: undefined, shareQuery: "pending" }), { kind: "hidden" });
  });

  it("trusts the server's active over the device clock (rule 9)", () => {
    // A fast phone clock puts expiresAt in the past; the server still says active.
    assert.deepEqual(ui({ status: "completed", share: { active: true, expiresAt: PAST } }), {
      kind: "active",
      expiresAt: PAST,
      canShareAgain: false,
    });
    assert.deepEqual(ui({ share: { active: true, expiresAt: PAST } }), {
      kind: "active",
      expiresAt: PAST,
      canShareAgain: true,
    });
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
    const text = section.blocks.map((b) => ("text" in b ? String(b.text) : "")).join(" ");
    // What the public page really shows (Task 53), and for how long.
    for (const fact of [
      "first name",
      "plate",
      "map positions",
      "From the time a driver accepts the trip until it ends",
      "stops showing the vehicle’s location but still shows the other details",
      "30 minutes after the trip ends",
      "6 hours",
      "makes a new link and ends the old one",
      "stop sharing at any time",
    ]) {
      assert.ok(text.includes(fact), fact);
    }
    assert.ok(!text.includes("shows only that the trip has ended"));
    // The location window in the notice is the server's POSITION_VISIBLE.
    assert.deepEqual([...SERVER_POSITION_VISIBLE], ["accepted", "arrived", "in_progress"]);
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
