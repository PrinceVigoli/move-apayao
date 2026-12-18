import assert from "node:assert/strict";
import test from "node:test";
import { isIsoDate } from "./iso-date";

test("isIsoDate accepts only real YYYY-MM-DD dates", () => {
  assert.equal(isIsoDate("2026-12-15"), true);
  assert.equal(isIsoDate("2028-02-29"), true);
  for (const bad of ["2026-02-31", "dddd-dd-dd", "2026-1-5", ""]) assert.equal(isIsoDate(bad), false, bad);
});
