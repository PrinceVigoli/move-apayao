import assert from "node:assert/strict";
import test from "node:test";
import { parseWithoutTracker } from "./fleet-vehicles";

test("parseWithoutTracker", () => {
  assert.deepEqual(parseWithoutTracker(undefined), { ok: true, value: false });
  assert.deepEqual(parseWithoutTracker("true"), { ok: true, value: true });
  assert.deepEqual(parseWithoutTracker("false"), { ok: true, value: false });
  assert.deepEqual(parseWithoutTracker("yes"), { ok: false });
  assert.deepEqual(parseWithoutTracker(["true"]), { ok: false });
});
