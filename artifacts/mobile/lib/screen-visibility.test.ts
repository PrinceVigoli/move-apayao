import { test } from "node:test";
import assert from "node:assert/strict";
import { isForegroundAppState } from "./screen-visibility";
import { CTRIKE_POLL_MS } from "./ctrike-view";

test("only a known background or inactive state hides the app", () => {
  assert.equal(isForegroundAppState("active"), true);
  assert.equal(isForegroundAppState("background"), false);
  assert.equal(isForegroundAppState("inactive"), false);
  // Not known yet at an Android start: the screen is on, keep polling.
  assert.equal(isForegroundAppState(null), true);
  assert.equal(isForegroundAppState(undefined), true);
  assert.equal(isForegroundAppState("unknown"), true);
});

test("the c-trike count refreshes about every 15 s", () => {
  assert.equal(CTRIKE_POLL_MS, 15_000);
});
