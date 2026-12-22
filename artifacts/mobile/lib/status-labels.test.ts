import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { humanizeEnum, statusLabel, statusTone } from "./status-labels";

describe("statusLabel", () => {
  it("maps known trip, reservation and run statuses", () => {
    assert.equal(statusLabel("in_progress"), "In progress");
    assert.equal(statusLabel("no_show"), "No show");
    assert.equal(statusLabel("on_route"), "On route");
    assert.equal(statusLabel("completed"), "Completed");
    assert.equal(statusLabel("municipal_admin"), "Municipal admin");
  });

  it("humanises unknown values, replacing every underscore", () => {
    assert.equal(statusLabel("some_new_long_value"), "Some new long value");
    assert.equal(humanizeEnum("FAILED_then_PASSED"), "Failed then passed");
  });

  it("is empty for missing values", () => {
    assert.equal(statusLabel(undefined), "");
    assert.equal(statusLabel(null), "");
    assert.equal(statusLabel(""), "");
    assert.equal(humanizeEnum("   "), "");
  });
});

describe("statusTone", () => {
  it("gives meaningful tones and falls back to neutral", () => {
    assert.equal(statusTone("completed"), "success");
    assert.equal(statusTone("cancelled"), "destructive");
    assert.equal(statusTone("no_show"), "destructive");
    assert.equal(statusTone("in_progress"), "warning");
    assert.equal(statusTone("whatever"), "neutral");
    assert.equal(statusTone(undefined), "neutral");
  });
});
