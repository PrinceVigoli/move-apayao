import assert from "node:assert/strict";
import test from "node:test";
import {
  RUN_CAPACITY,
  buildRunRows,
  ejeepRunsDocument,
  summarizeRuns,
  type RunPlaceSource,
  type RunReportRow,
  type RunSource,
} from "./ejeep-runs";

function run(over: Partial<RunSource> = {}): RunSource {
  return {
    id: 1,
    serviceDate: "2027-03-01",
    routeName: "Pudtol–Luna",
    direction: "to_asc",
    departureAt: new Date("2027-02-28T22:00:00Z"),
    startedAt: new Date("2027-02-28T22:02:00Z"),
    endedAt: new Date("2027-02-28T22:40:00Z"),
    status: "completed",
    driverName: "Carla Diaz",
    plate: "EJ 001",
    distanceKm: 20.5,
    distanceSource: "osrm_match",
    ...over,
  };
}

/** One place row per segment, the way fixed_loop_places stores them. */
function places(runId: number, reservationId: number, status: string, source: string, placeNumbers: number[], segments = 1, placeType = "seated"): RunPlaceSource[] {
  return placeNumbers.flatMap((placeNumber) =>
    Array.from({ length: segments }, () => ({ runId, reservationId, status, source, placeType, placeNumber })),
  );
}

test("buildRunRows counts passengers as places, once per reservation however many segments (C10)", () => {
  const rows = buildRunRows(
    [run({ id: 1 })],
    [
      // A 3-seat app reservation spanning 2 segments, plus a 1-place walk-in: 4 aboard.
      ...places(1, 10, "completed", "app", [1, 2, 3], 2),
      ...places(1, 11, "completed", "walk_in", [4]),
      ...places(1, 12, "no_show", "app", [5, 6]),
      ...places(1, 13, "cancelled", "app", [7]),
      ...places(1, 14, "boarded", "app", [1], 1, "standing"),
    ],
  );
  const r = rows[0]!;
  assert.equal(r.capacity, RUN_CAPACITY);
  assert.equal(r.boarded, 5);
  assert.equal(r.walkIns, 1);
  assert.equal(r.noShows, 2);
  assert.equal(r.cancelled, 1);
  // Reserved = app reservations not cancelled: 3 + 2 + 1.
  assert.equal(r.reserved, 6);
  assert.equal(r.loadFactor, Math.round((5 / RUN_CAPACITY) * 10_000) / 10_000);
  assert.equal(r.directionLabel, "To ASC");
});

test("buildRunRows: km is the run's measured distance only; a cancelled run has no load factor", () => {
  const [measured, unmeasured, cancelled] = buildRunRows(
    [
      run({ id: 1 }),
      run({ id: 2, distanceKm: 20, distanceSource: "no_gps" }),
      run({ id: 3, status: "cancelled", startedAt: null, distanceKm: null, distanceSource: null }),
    ],
    [],
  );
  assert.equal(measured!.km, 20.5);
  assert.equal(unmeasured!.km, null);
  assert.equal(cancelled!.km, null);
  assert.equal(cancelled!.loadFactor, null);
  assert.equal(cancelled!.startedAt, null);
});

function fixture(): RunReportRow[] {
  return buildRunRows(
    [
      run({ id: 1, distanceKm: 20.5 }),
      run({ id: 2, direction: "to_pudtol", departureAt: new Date("2027-02-28T23:00:00Z"), distanceKm: 19.25 }),
      run({ id: 3, distanceKm: 18, distanceSource: "gps_partial" }),
      run({ id: 4, status: "cancelled", startedAt: null, endedAt: null, distanceKm: null, distanceSource: null }),
      run({ id: 5, status: "scheduled", startedAt: null, endedAt: null, distanceKm: null, distanceSource: null }),
    ],
    [
      ...places(1, 1, "completed", "app", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
      ...places(1, 2, "no_show", "app", [11]),
      ...places(2, 3, "completed", "walk_in", [1, 2, 3]),
      ...places(2, 4, "no_show", "app", [4, 5]),
      ...places(2, 5, "completed", "app", [6]),
      ...places(3, 6, "completed", "app", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]),
      ...places(4, 7, "cancelled", "app", [1]),
    ],
  );
}

test("summarizeRuns: KPIs equal the sums of the run rows (A15)", () => {
  const rows = fixture();
  const s = summarizeRuns(rows);
  assert.equal(s.runs, 5);
  assert.equal(s.completedRuns, 3);
  assert.equal(s.cancelledRuns, 1);
  assert.equal(s.km, Math.round(rows.reduce((a, r) => a + (r.km ?? 0), 0) * 1000) / 1000);
  assert.equal(s.km, 57.75);
  assert.equal(s.passengersCarried, rows.reduce((a, r) => a + r.boarded, 0));
  // No-show rate: no-show places over reserved app places.
  const reserved = rows.reduce((a, r) => a + r.reserved, 0);
  const noShows = rows.reduce((a, r) => a + r.noShows, 0);
  assert.equal(s.noShowRate, Math.round((noShows / reserved) * 10_000) / 10_000);
  // Average load factor over completed runs only.
  const completed = rows.filter((r) => r.status === "completed");
  const mean = completed.reduce((a, r) => a + r.boarded / r.capacity, 0) / completed.length;
  assert.equal(s.averageLoadFactor, Math.round(mean * 10_000) / 10_000);
  assert.equal(s.unmeasuredRuns, 0);
});

test("summarizeRuns: no completed runs or reservations give blanks, not zero", () => {
  const s = summarizeRuns([]);
  assert.equal(s.runs, 0);
  assert.equal(s.averageLoadFactor, null);
  assert.equal(s.noShowRate, null);
  assert.equal(s.km, 0);
});

test("summarizeRuns: top 10 fullest runs and routes with the most no-shows", () => {
  const s = summarizeRuns(fixture());
  assert.deepEqual(s.fullestRuns.map((r) => r.id), [3, 1, 2]);
  assert.deepEqual(s.routesByNoShows, [
    { route: "Pudtol–Luna (To Pudtol)", noShows: 2, runs: 1 },
    { route: "Pudtol–Luna (To ASC)", noShows: 1, runs: 4 },
  ]);
});

test("ejeepRunsDocument: a Runs sheet with the Part 9 columns", () => {
  const rows = fixture();
  const doc = ejeepRunsDocument({ period: { from: "2027-03-01", to: "2027-03-01" }, runs: rows, summary: summarizeRuns(rows) });
  assert.equal(doc.title, "E-jeep runs and loops");
  assert.deepEqual(doc.sheets.map((s) => s.name), ["Runs"]);
  const headers = doc.sheets[0]!.columns.map((c) => c.header);
  for (const h of ["Date", "Route", "Scheduled departure", "Actual start", "Actual end", "Driver", "Plate", "Capacity", "Reserved", "Boarded", "No-shows", "Walk-ins", "Cancelled", "Km"]) {
    assert.ok(headers.includes(h), h);
  }
  const labels = doc.kpiTables[0]!.rows.map((r) => r.label);
  for (const l of ["Runs", "Average boarded per place", "No-show rate", "Total km"]) assert.ok(labels.includes(l), l);
  assert.ok(doc.notes!.includes("No-shows include booked places the driver had not marked when the trip ended."));
});

test("ejeepRunsDocument: a busy trip over 100% does not read as an overloaded e-jeep", () => {
  // 25 people get on, 15 get off on the way, 15 others take their places.
  const rows = buildRunRows([run()], Array.from({ length: 40 }, (_, i) => places(1, i + 1, "completed", "walk_in", [(i % 25) + 1])).flat());
  assert.equal(rows[0]!.loadFactor, 1.3793);
  const doc = ejeepRunsDocument({ period: { from: "2027-03-01", to: "2027-03-01" }, runs: rows, summary: summarizeRuns(rows) });
  assert.ok(!/load factor|fullest/i.test(JSON.stringify([doc.notes, doc.kpiTables, doc.tops, doc.sheets[0]!.columns])));
  const column = doc.sheets[0]!.columns.find((c) => c.key === "loadFactor")!;
  assert.equal(column.header, "Boarded per place");
  assert.ok(column.width! > column.header.length, "the bold header fits in Excel");
  const top = doc.tops.find((t) => t.title === "Runs with the most passengers")!;
  assert.equal(top.columns.at(-1)!.header, "Boarded per place");
  assert.equal(top.rows[0]!.loadFactor, 1.3793);
  assert.ok(doc.notes!.some((note) => note.includes("It can be more than 100%, because a place is used again when someone gets off.")));
});
