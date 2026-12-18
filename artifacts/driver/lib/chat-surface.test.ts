import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  chatPushOnScreen,
  chatPushTappedThisLaunch,
  chatScreenShowing,
  noteChatPushTapped,
  chatSurface,
  claimChatSurface,
  resetChatSurface,
} from "./chat-surface";

describe("chat surface (push banner suppression, review m4/m11)", () => {
  it("a claim marks the trip on screen; its release clears it", () => {
    resetChatSurface();
    const release = claimChatSurface(7, "chat");
    assert.equal(chatPushOnScreen(7), true);
    assert.equal(chatPushOnScreen(8), false);
    assert.equal(chatPushOnScreen(null), false);
    release();
    assert.equal(chatSurface(), null);
    assert.equal(chatPushOnScreen(7), false);
  });

  it("handover: the chat opening over the navigation screen keeps its claim when navigation releases late", () => {
    resetChatSurface();
    const releaseNav = claimChatSurface(7, "nav");
    const releaseChat = claimChatSurface(7, "chat");
    releaseNav();
    assert.deepEqual(chatSurface(), { tripId: 7, kind: "chat" });
    releaseChat();
    assert.equal(chatSurface(), null);
  });

  it("a tapped push for the chat already showing opens nothing; on the navigation screen it opens the chat", () => {
    resetChatSurface();
    const release = claimChatSurface(7, "nav");
    assert.equal(chatScreenShowing(7), false);
    release();
    claimChatSurface(7, "chat");
    assert.equal(chatScreenShowing(7), true);
    assert.equal(chatScreenShowing(8), false);
  });

  it("a tapped chat push this launch takes precedence over resuming navigation (review m5)", () => {
    resetChatSurface();
    assert.equal(chatPushTappedThisLaunch(), false);
    noteChatPushTapped();
    assert.equal(chatPushTappedThisLaunch(), true);
  });
});
