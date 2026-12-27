import assert from "node:assert/strict";
import { test } from "node:test";
import { REPORT_DETAILS_MAX, reportDescription, reportMissing, type ReportDraft } from "./report";

const draft = (over: Partial<ReportDraft> = {}): ReportDraft => ({
  type: "flood",
  severity: "medium",
  details: "",
  located: true,
  ...over,
});

test("nothing is chosen for them: a report needs a kind and how serious it is", () => {
  assert.equal(reportMissing(draft({ type: null, severity: null })), "Choose what happened.");
  assert.equal(reportMissing(draft({ severity: null })), "Choose how serious it is.");
  assert.equal(reportMissing(draft()), null);
});

test("without a location the place must be written", () => {
  assert.equal(reportMissing(draft({ located: false, details: "  " })), "Write where it happened, or turn on location.");
  assert.equal(reportMissing(draft({ located: false, details: "Bridge in Luna" })), null);
  // A serious one asks for the location itself, with 911 beside it.
  assert.equal(reportMissing(draft({ located: false, severity: "high" })), null);
  assert.equal(reportMissing(draft({ located: false, severity: "critical" })), null);
});

test("the team is told when the point on the map is not the place", () => {
  assert.equal(reportDescription(" Deep water ", true), "Deep water");
  assert.equal(reportDescription("  ", true), undefined);
  assert.equal(
    reportDescription("Bridge in Luna", false),
    "Bridge in Luna\n\n(Sent without a location. The point on the map is not where it happened.)",
  );
  // The server refuses more than 2,000 characters.
  assert.ok(reportDescription("x".repeat(REPORT_DETAILS_MAX), false)!.length <= 2000);
});
