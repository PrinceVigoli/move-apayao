import test from "node:test";
import assert from "node:assert/strict";
import { statusLabel, statusTone } from "./status-label";

test("statusLabel: known statuses get friendly words", () => {
  assert.equal(statusLabel("in_progress"), "In progress");
  assert.equal(statusLabel("arrived"), "At pickup");
  assert.equal(statusLabel("no_show"), "No-show");
  assert.equal(statusLabel("on_route"), "On route");
  assert.equal(statusLabel("matched"), "New request");
});

test("statusLabel: unknown statuses replace every underscore, not just the first", () => {
  assert.equal(statusLabel("waiting_for_driver_ack"), "Waiting for driver ack");
  assert.equal(statusLabel(""), "Unknown");
  assert.equal(statusLabel(null), "Unknown");
  assert.equal(statusLabel(undefined), "Unknown");
});

test("statusTone: done is success, stopped is danger, live work is info, unknown is neutral", () => {
  assert.equal(statusTone("completed"), "success");
  assert.equal(statusTone("boarded"), "success");
  assert.equal(statusTone("cancelled"), "danger");
  assert.equal(statusTone("no_show"), "danger");
  assert.equal(statusTone("boarding"), "info");
  assert.equal(statusTone("something_new"), "neutral");
  assert.equal(statusTone(undefined), "neutral");
  assert.equal(statusTone("constructor"), "neutral");
  assert.equal(statusLabel("constructor"), "Constructor");
});
