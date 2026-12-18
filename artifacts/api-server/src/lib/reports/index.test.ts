import assert from "node:assert/strict";
import test from "node:test";
import { REPORT_KEYS, REPORTS, reportDefinition } from "./index";

test("the Part 9 reports, Part 12's sustainability report and wellness statistics are registered with their titles", () => {
  assert.deepEqual([...REPORT_KEYS], ["trips", "drivers", "ejeep-runs", "safety", "sustainability", "wellness-stats"]);
  assert.deepEqual(
    REPORT_KEYS.map((k) => [k, REPORTS[k].key, REPORTS[k].title]),
    [
      ["trips", "trips", "Trips and ridership"],
      ["drivers", "drivers", "Driver and vehicle performance"],
      ["ejeep-runs", "ejeep-runs", "E-jeep runs and loops"],
      ["safety", "safety", "Incidents, feedback and tracker alerts"],
      ["sustainability", "sustainability", "Sustainability (estimated)"],
      ["wellness-stats", "wellness-stats", "Wellness statistics (anonymous)"],
    ],
  );
});

test("reportDefinition rejects unknown keys", () => {
  assert.equal(reportDefinition("trips")?.key, "trips");
  for (const bad of ["", "Trips", "ejeep_runs", "constructor", "__proto__", undefined, ["trips"]]) {
    assert.equal(reportDefinition(bad), null, String(bad));
  }
});
