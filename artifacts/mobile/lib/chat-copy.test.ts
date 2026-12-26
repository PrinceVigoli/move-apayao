import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FIX_MAX_AGE_MS,
  LOCATION_APPROXIMATE_M,
  LOCATION_UNUSABLE_M,
  PASSENGER_QUICK_REPLIES,
  SHARE_LOCATION_CODE,
  arrivalAnnouncement,
  bubbleAccessibilityLabel,
  chatButtonText,
  chatOpenAfterRide,
  chatRideStatus,
  chatShortcuts,
  chatStatusText,
  closedReasonText,
  driverMessageLine,
  failureText,
  locationShareDecision,
  messageText,
  photoAccessibilityLabel,
  photoLoadNote,
  quickReplyLabel,
  splitLinks,
} from "./chat-copy";
import type { ChatMessage } from "./chat-core";

describe("quick replies", () => {
  it("lists the passenger codes from the spec, with English labels", () => {
    assert.deepEqual(
      PASSENGER_QUICK_REPLIES.map((q) => [q.code, q.label]),
      [
        ["coming_out", "I'm coming out now"],
        ["at_pickup", "I'm at the pickup point"],
        ["wait_2_min", "Please wait 2 minutes"],
        ["where_are_you", "Where are you?"],
      ],
    );
    assert.equal(SHARE_LOCATION_CODE, "share_location");
  });

  it("labels the driver's codes too, falling back to the stored text", () => {
    assert.equal(quickReplyLabel("on_my_way", null), "I'm on my way");
    assert.equal(quickReplyLabel("cant_find_you", null), "I can't find you — where exactly are you?");
    assert.equal(quickReplyLabel("future_code", "Stored text"), "Stored text");
    assert.equal(quickReplyLabel("toString", null), "Quick reply", "no prototype lookups");
  });

  it("are about the pickup: gone during the ride; after it only the location, for something left behind", () => {
    for (const status of ["accepted", "arrived"]) assert.equal(chatShortcuts(status), "all", status);
    for (const status of ["in_progress", "cancelled", "requested", "matched", undefined]) {
      assert.equal(chatShortcuts(status), "none", String(status));
    }
    assert.equal(chatShortcuts("completed"), "location");
  });

  // Source check: the page needs React Native, which node cannot load.
  it("without any of them their row takes no room; writing and photos stay", () => {
    const chat = readFileSync(new URL("../app/trip/[id]/chat.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
    assert.match(chat, /const status = chatRideStatus\(trip\?\.status, snapshot\?\.closesAt\);\s*const shortcuts = chatShortcuts\(status\);/);
    assert.match(chat, /\{chatStatusText\(status, connected\)\}/);
    const composer = chat.slice(chat.indexOf("styles.composerWrap,"));
    const row = composer.match(/\{shortcuts !== "none" && \(\s*<ScrollView([\s\S]*?)<\/ScrollView>\n {12}\)\}/)?.[1] ?? "";
    assert.match(row, /accessibilityLabel=\{shortcuts === "all" \? "Quick replies" : undefined\}/);
    // The replies go, the location behind them stays.
    assert.match(row, /\{shortcuts === "all" &&\s*PASSENGER_QUICK_REPLIES\.map\([\s\S]*?\n {18}\)\)\}\s*<Pressable\s+onPress=\{shareLocation\}/);
    for (const stays of ["<TextInput", 'accessibilityLabel="Send message"', 'icon="camera"', 'icon="image"']) {
      assert.ok(composer.includes(stays) && !row.includes(stays), stays);
    }
    // An empty chat does not point at what is not there.
    assert.match(
      chat,
      /shortcuts === "all"\s*\? "Send your driver a message\. Quick replies below are one tap\."\s*: "Send your driver a message\."/,
    );
  });
});

describe("the chat button on the page of a ride", () => {
  const DONE = "2026-12-26T02:00:00.000Z";
  const at = (minutes: number) => Date.parse(DONE) + minutes * 60_000;
  const trip = { status: "completed", completedAt: DONE };
  const open = { chatOpen: true, closesAt: new Date(at(30)).toISOString() };
  const text = (over: Partial<Parameters<typeof chatButtonText>[0]> = {}) =>
    chatButtonText({ trip, chat: open, answeredAt: 0, firstName: "Ramon", nowMs: at(1), ...over });
  const LEFT = "Left something behind? Message Ramon";

  it("after the ride it asks about something left behind while the driver can be written to", () => {
    assert.equal(text(), "Left something behind? Message Ramon");
    assert.equal(text({ firstName: null }), "Left something behind? Message your driver");
    assert.equal(text({ nowMs: at(29.9) }), "Left something behind? Message Ramon");
    assert.equal(text({ nowMs: at(30) }), "View chat");
    assert.equal(text({ chat: { ...open, chatOpen: false } }), "View chat");
    assert.equal(text({ chat: undefined }), "View chat");
  });

  it("a chat read before the ride's end does not know when it closes: half an hour after that end", () => {
    const chat = { chatOpen: true, closesAt: null };
    assert.equal(text({ chat, nowMs: at(29.9) }), "Left something behind? Message Ramon");
    assert.equal(text({ chat, nowMs: at(30) }), "View chat");
    // Without an end nobody knows: no promise.
    for (const completedAt of [null, undefined]) assert.equal(text({ trip: { ...trip, completedAt }, chat }), "View chat");
  });

  it("before that end as it was, and a cancelled ride has only what was written", () => {
    for (const status of ["accepted", "arrived", "in_progress"]) {
      assert.equal(text({ trip: { status, completedAt: null }, chat: { chatOpen: true, closesAt: null } }), "Message your driver", status);
    }
    assert.equal(text({ trip: { status: "cancelled", completedAt: null }, chat: { chatOpen: true, closesAt: null } }), "View chat");
  });

  it("the server's answer of just now counts, whatever date the phone has", () => {
    // Both times are the phone's own: 31 minutes fast and slow, one minute after the ride.
    for (const wrong of [31, -31, 60 * 24 * 400]) {
      const nowMs = at(1 + wrong);
      for (const age of [0, 15_000, 59_999]) {
        assert.equal(text({ nowMs, answeredAt: nowMs - age }), LEFT, `${wrong} min, ${age} ms`);
        // A chat read right before the ride's end, too.
        assert.equal(text({ nowMs, answeredAt: nowMs - age, chat: { chatOpen: true, closesAt: null } }), LEFT);
        // It ends when the server says so.
        assert.equal(text({ nowMs, answeredAt: nowMs - age, chat: { ...open, chatOpen: false } }), "View chat");
      }
    }
  });

  it("an older copy is judged by the time it closes and the phone's clock", () => {
    for (const age of [60_000, 10 * 60_000]) {
      assert.equal(text({ nowMs: at(20), answeredAt: at(20) - age }), LEFT);
      assert.equal(text({ nowMs: at(31), answeredAt: at(31) - age }), "View chat");
    }
    // Restored from the phone the next day, or with a clock that was put back since: its time says nothing.
    assert.equal(text({ nowMs: at(60 * 24), answeredAt: at(1) }), "View chat");
    assert.equal(text({ nowMs: at(45), answeredAt: at(50) }), "View chat");
    assert.equal(text({ nowMs: at(5), answeredAt: at(50) }), LEFT);
  });

  it("is asked for until the server says that it is closed, so that the words change then", () => {
    assert.equal(chatOpenAfterRide(trip, open, 0, at(1)), true);
    assert.equal(chatOpenAfterRide(trip, open, 0, at(30)), false);
    for (const answeredAt of [0, at(1)]) {
      assert.equal(chatOpenAfterRide(undefined, open, answeredAt, at(1)), false);
      assert.equal(chatOpenAfterRide({ ...trip, status: "in_progress" }, open, answeredAt, at(1)), false);
      assert.equal(chatOpenAfterRide({ ...trip, status: "cancelled" }, open, answeredAt, at(1)), false);
    }
    const page = readFileSync(new URL("../app/trip/[id].tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
    assert.match(
      page,
      /refetchInterval: \(data\) =>\s*tripScreenVisible &&\s*\(CHAT_ACTIVE_STATUSES\.includes\(trip\?\.status \?\? ""\) \|\| \(trip\?\.status === "completed" && data\?\.chatOpen\)\)\s*\? CHAT_POLL_MS\s*: false,/,
    );
    assert.match(page, /chatButtonText\(\{\s*trip,\s*chat,\s*answeredAt: chatQuery\.dataUpdatedAt,/);
    // The eye and the ear get the same words.
    assert.match(page, /accessibilityLabel=\{\s*unread > 0 \? `\$\{chatText\}, \$\{unread\} unread \$\{unread === 1 \? "message" : "messages"\}` : chatText\s*\}/);
    assert.match(page, /<AppText variant="bodyStrong" style=\{\{ flex: 1 \}\}>\s*\{chatText\}\s*<\/AppText>/);
  });
});

describe("the line under the driver's name", () => {
  it("says how the ride is, and Live only while there is a ride", () => {
    assert.equal(chatStatusText("accepted", true), "Driver is on the way · Live");
    assert.equal(chatStatusText("arrived", true), "Driver has arrived · Live");
    assert.equal(chatStatusText("in_progress", true), "On your trip · Live");
    assert.equal(chatStatusText("in_progress", false), "On your trip");
    assert.equal(chatStatusText(undefined, true), "Trip chat · Live");
    // The chat stays open for a while after the ride.
    for (const live of [true, false]) {
      assert.equal(chatStatusText("completed", live), "Trip completed");
      assert.equal(chatStatusText("cancelled", live), "Trip cancelled");
    }
  });

  it("the chat knows that the ride is done when the trip could not be loaded, or is an old one", () => {
    const closesAt = "2026-12-25T09:30:00.000Z";
    for (const known of [undefined, "in_progress", "completed"]) {
      assert.equal(chatRideStatus(known, closesAt), "completed");
      assert.equal(chatStatusText(chatRideStatus(known, closesAt), true), "Trip completed");
    }
    // Without that time it is the trip that says it.
    for (const none of [null, undefined]) {
      assert.equal(chatRideStatus(undefined, none), undefined);
      assert.equal(chatRideStatus("in_progress", none), "in_progress");
      assert.equal(chatRideStatus("cancelled", none), "cancelled");
    }
  });
});

describe("the driver's newest unread message on the tracking page", () => {
  const START = "2026-12-26T02:00:00.000Z";
  const minute = (n: number) => new Date(Date.parse(START) + n * 60_000).toISOString();
  const message = (id: number, over: Partial<ChatMessage> = {}): ChatMessage => ({
    id,
    tripId: 7,
    driverId: "d-1",
    senderRole: "driver",
    mine: false,
    kind: "text",
    body: `Text ${id}`,
    quickReplyCode: null,
    lat: null,
    lon: null,
    clientMessageId: null,
    createdAt: minute(id - 10),
    ...over,
  });
  const line = (messages: ChatMessage[], over: Partial<Parameters<typeof driverMessageLine>[0]> = {}) =>
    driverMessageLine({ messages, myLastReadId: 0, driverId: "d-1", firstName: "Ramon", riding: false, startedAt: null, ...over });

  it("says who wrote and what", () => {
    assert.equal(line([message(1, { body: "I will stop at the main gate" })]), "Ramon: I will stop at the main gate");
    assert.equal(line([message(1, { body: "Blue roof\n\n  by the   gate" })]), "Ramon: Blue roof by the gate");
    assert.equal(line([message(1, { kind: "quick_reply", body: "x", quickReplyCode: "on_my_way" })]), "Ramon: I'm on my way");
    const photo = { body: "Sent a photo. Update the app to see it.", photo: { width: 4, height: 3 } };
    assert.equal(line([message(1, photo)]), "Ramon sent a photo");
    assert.equal(line([message(1, { kind: "location", body: null, lat: 18.2, lon: 121.4 })]), "Ramon shared a location");
  });

  it("a driver without a name", () => {
    assert.equal(line([message(1)], { firstName: null }), "Your driver: Text 1");
    assert.equal(line([message(1, { photo: { width: 4, height: 3 } })], { firstName: null }), "Your driver sent a photo");
  });

  it("only the newest one, and only while it is not read", () => {
    assert.equal(line([]), null);
    assert.equal(line([message(1), message(2), message(3)]), "Ramon: Text 3");
    assert.equal(line([message(1), message(2)], { myLastReadId: 1 }), "Ramon: Text 2");
    assert.equal(line([message(1), message(2)], { myLastReadId: 2 }), null);
  });

  it("never the passenger's own, a removed one, or one of the driver before", () => {
    const own = message(2, { mine: true, senderRole: "passenger" });
    const removed = message(3, { kind: "deleted", body: null });
    const other = message(4, { driverId: "d-0" });
    assert.equal(line([message(1), own, removed, other]), "Ramon: Text 1");
    assert.equal(line([own, removed, other]), null);
  });

  it("during the ride only what was sent after it began", () => {
    const riding = { riding: true, startedAt: START };
    // Message 10 is as old as the start of the ride, 9 is a minute older.
    assert.equal(line([message(8), message(9)], riding), null);
    assert.equal(line([message(9), message(10)], riding), "Ramon: Text 10");
    assert.equal(line([message(9), message(12)], riding), "Ramon: Text 12");
    // The start is not here yet: better none than an old one.
    for (const startedAt of [null, undefined]) assert.equal(line([message(12)], { riding: true, startedAt }), null);
  });
});

describe("messageText", () => {
  const base = { kind: "text", body: "hi", quickReplyCode: null } as const;
  it("shows the text, the quick reply, a location or a removed message", () => {
    assert.equal(messageText(base), "hi");
    assert.equal(messageText({ kind: "quick_reply", body: "x", quickReplyCode: "arrived" }), "I've arrived at the pickup");
    assert.equal(messageText({ kind: "location", body: null, quickReplyCode: null }), "Shared a location");
    assert.equal(messageText({ kind: "deleted", body: null, quickReplyCode: null }), "Message removed");
  });

  const old = "Sent a photo. Update the app to see it.";
  it("a photo is a photo before anything else: never the old-app sentence", () => {
    assert.equal(messageText({ kind: "text", body: old, quickReplyCode: null, photo: { width: 4, height: 3 } }), "Photo");
    assert.equal(messageText({ kind: "text", body: old, quickReplyCode: null, photo: null }), old, "someone typed it");
    assert.equal(messageText({ kind: "photo", body: null, quickReplyCode: null }), "Photo", "one still on this phone");
    assert.equal(messageText({ kind: "deleted", body: null, quickReplyCode: null, photo: null }), "Message removed", "erased");
  });

  it("a new photo is announced as a photo, a new text as before", () => {
    const photo = { kind: "text", body: old, quickReplyCode: null, photo: { width: 4, height: 3 } };
    assert.equal(arrivalAnnouncement("Driver Ramon", photo), "Driver Ramon sent a photo");
    assert.equal(arrivalAnnouncement("Driver Ramon", base), "Driver Ramon says: hi");
  });

  it("the screen reader says who sent a photo, when, and how it stands", () => {
    assert.equal(photoAccessibilityLabel({ sender: "Ramon", time: "4:43 PM", state: null }), "Photo from Ramon, 4:43 PM");
    assert.equal(photoAccessibilityLabel({ sender: "you", time: "4:44 PM", state: "Seen" }), "Photo from you, 4:44 PM. Seen");
  });

  it("a photo that is not there says why; 'needs signal' only when it is the signal", () => {
    assert.equal(photoLoadNote("no_signal"), "Photo · needs signal to open");
    assert.equal(photoLoadNote("gone"), "Photo removed");
    assert.equal(photoLoadNote("failed"), "Photo not loaded");
    assert.equal(photoLoadNote("loading"), null);
    assert.equal(photoLoadNote("ready"), null);
  });

  it("the photo limit is said in full under the photo", () => {
    assert.equal(failureText("photo_limit", null), "Not sent — You have sent the most photos for this trip.");
    assert.equal(failureText("invalid", "Only photos can be sent."), "Not sent — Only photos can be sent.");
    assert.equal(failureText("closed", "cancelled"), "Not sent — chat closed");
  });
});

describe("closedReasonText", () => {
  it("explains each reason", () => {
    assert.match(closedReasonText("cancelled"), /cancelled/);
    assert.match(closedReasonText("expired"), /30 minutes/);
    assert.match(closedReasonText("not_started"), /accept/);
    assert.match(closedReasonText("reassigned"), /another driver/);
    assert.match(closedReasonText(null), /closed/i);
  });
});

describe("splitLinks", () => {
  it("finds http(s) and www links, leaving punctuation outside", () => {
    assert.deepEqual(splitLinks("See https://maps.app/x?y=1. ok"), [
      { text: "See ", url: null },
      { text: "https://maps.app/x?y=1", url: "https://maps.app/x?y=1" },
      { text: ". ok", url: null },
    ]);
    assert.deepEqual(splitLinks("www.example.com"), [{ text: "www.example.com", url: "https://www.example.com" }]);
  });

  it("returns plain text as one segment, and never links other schemes", () => {
    assert.deepEqual(splitLinks("call 0917 123 4567"), [{ text: "call 0917 123 4567", url: null }]);
    assert.deepEqual(splitLinks("javascript:alert(1)"), [{ text: "javascript:alert(1)", url: null }]);
    assert.deepEqual(splitLinks(""), []);
  });

  it("drops a closing parenthesis that isn't part of the link", () => {
    assert.deepEqual(splitLinks("(https://a.ph/b)"), [
      { text: "(", url: null },
      { text: "https://a.ph/b", url: "https://a.ph/b" },
      { text: ")", url: null },
    ]);
  });
});

describe("locationShareDecision", () => {
  const now = 1_000_000;
  const fix = (over: Partial<{ lat: number; lon: number; accuracyM: number | null; fixedAtMs: number }> = {}) => ({
    lat: 18.0,
    lon: 121.2,
    accuracyM: 12,
    fixedAtMs: now - 1000,
    ...over,
  });

  it("an accurate, fresh fix inside Apayao is shared as is", () => {
    assert.deepEqual(locationShareDecision(fix(), now), { kind: "ok", accuracyM: 12 });
  });

  it("asks again when the fix is approximate or its accuracy unknown", () => {
    assert.deepEqual(locationShareDecision(fix({ accuracyM: LOCATION_APPROXIMATE_M + 1 }), now), {
      kind: "approximate",
      accuracyM: LOCATION_APPROXIMATE_M + 1,
    });
    assert.deepEqual(locationShareDecision(fix({ accuracyM: null }), now), { kind: "approximate", accuracyM: null });
  });

  it("refuses a stale fix, a useless one and one outside Apayao", () => {
    assert.equal(locationShareDecision(fix({ fixedAtMs: now - FIX_MAX_AGE_MS - 1 }), now).kind, "stale");
    assert.equal(locationShareDecision(fix({ accuracyM: LOCATION_UNUSABLE_M + 1 }), now).kind, "too_imprecise");
    assert.equal(locationShareDecision(fix({ lat: 14.6, lon: 121.0 }), now).kind, "outside_area");
    assert.equal(locationShareDecision(fix({ lat: Number.NaN }), now).kind, "outside_area");
  });

  it("a fix stamped slightly in the future (clock skew) still counts as fresh", () => {
    assert.equal(locationShareDecision(fix({ fixedAtMs: now + 2000 }), now).kind, "ok");
  });
});

describe("bubbleAccessibilityLabel", () => {
  it("names the sender, the time, the text and the state", () => {
    assert.equal(
      bubbleAccessibilityLabel({ sender: "Driver Ana", time: "3:05 PM", text: "On my way", state: null }),
      "Driver Ana, 3:05 PM: On my way",
    );
    assert.equal(
      bubbleAccessibilityLabel({ sender: "You", time: "3:06 PM", text: "ok", state: "Seen" }),
      "You, 3:06 PM: ok. Seen",
    );
  });
});
