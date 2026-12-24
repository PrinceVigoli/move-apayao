import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DRIVER_QUICK_REPLIES,
  MOVING_LOCK_TEXT,
  bubbleAccessibilityLabel,
  closedReasonText,
  failureText,
  insideApayao,
  messageText,
  quickReplyLabel,
  splitLinks,
} from "./chat-copy";

describe("quick replies", () => {
  it("lists the driver codes from the spec, with English labels, in spec order", () => {
    assert.deepEqual(
      DRIVER_QUICK_REPLIES.map((q) => [q.code, q.label]),
      [
        ["on_my_way", "I'm on my way"],
        ["arrived", "I've arrived at the pickup"],
        ["running_late", "Running about 5 minutes late"],
        ["wait_at_road", "Please wait by the main road"],
        ["cant_find_you", "I can't find you — where exactly are you?"],
      ],
    );
  });

  it("labels the passenger's codes too, falling back to the stored text", () => {
    assert.equal(quickReplyLabel("coming_out", null), "I'm coming out now");
    assert.equal(quickReplyLabel("at_pickup", null), "I'm at the pickup point");
    assert.equal(quickReplyLabel("wait_2_min", null), "Please wait 2 minutes");
    assert.equal(quickReplyLabel("where_are_you", null), "Where are you?");
    assert.equal(quickReplyLabel("future_code", "Stored text"), "Stored text");
    assert.equal(quickReplyLabel("toString", null), "Quick reply", "no prototype lookups");
    assert.equal(quickReplyLabel("__proto__", "  "), "Quick reply");
  });

  it("the typing-lock notice is the spec text", () => {
    assert.equal(MOVING_LOCK_TEXT, "Pull over to type — quick replies still work");
  });
});

describe("messageText", () => {
  it("shows the text, the quick reply, a location or a removed message", () => {
    assert.equal(messageText({ kind: "text", body: "hi", quickReplyCode: null }), "hi");
    assert.equal(messageText({ kind: "quick_reply", body: "x", quickReplyCode: "coming_out" }), "I'm coming out now");
    assert.equal(messageText({ kind: "location", body: null, quickReplyCode: null }), "Shared a location");
    assert.equal(messageText({ kind: "deleted", body: null, quickReplyCode: null }), "Message removed");
  });

  it("a photo is a photo before anything else: never the old-app sentence", () => {
    const old = "Sent a photo. Update the app to see it.";
    assert.equal(messageText({ kind: "text", body: old, quickReplyCode: null, photo: { width: 4, height: 3 } }), "Photo");
    assert.equal(messageText({ kind: "text", body: old, quickReplyCode: null, photo: null }), old, "someone typed it");
    assert.equal(messageText({ kind: "photo", body: null, quickReplyCode: null }), "Photo", "one still on this phone");
  });

  it("the photo limit is said in full under the photo", () => {
    assert.equal(failureText("photo_limit", null), "Not sent — You have sent the most photos for this trip.");
  });
});

describe("closedReasonText", () => {
  it("explains each reason from the driver's side", () => {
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

describe("insideApayao", () => {
  it("accepts a point in the province and refuses anything else", () => {
    assert.equal(insideApayao(18.0, 121.2), true);
    assert.equal(insideApayao(17.5, 120.7), true, "edges count");
    assert.equal(insideApayao(14.6, 121.0), false);
    assert.equal(insideApayao(Number.NaN, 121.2), false);
  });
});

describe("bubbleAccessibilityLabel", () => {
  it("names the sender, the time, the text and the state", () => {
    assert.equal(
      bubbleAccessibilityLabel({ sender: "Passenger Ana", time: "3:05 PM", text: "Where are you?", state: null }),
      "Passenger Ana, 3:05 PM: Where are you?",
    );
    assert.equal(
      bubbleAccessibilityLabel({ sender: "You", time: "3:06 PM", text: "ok", state: "Seen" }),
      "You, 3:06 PM: ok. Seen",
    );
  });
});
