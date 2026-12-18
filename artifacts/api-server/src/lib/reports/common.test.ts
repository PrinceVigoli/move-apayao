import assert from "node:assert/strict";
import test from "node:test";
import {
  capNote,
  coordinateLabel,
  formatManilaDateTime,
  loadCapped,
  passengerRef,
  personLabel,
  roundCoord,
  TRIP_PLACE_DECIMALS,
  tripPlaceLabel,
  type CappedSource,
} from "./common";

test("passengerRef: only the first 8 characters of the account id", () => {
  assert.equal(passengerRef("3f2b9c4e-1a2b-4c3d-9e8f-0123456789ab"), "3f2b9c4e");
  assert.equal(passengerRef(null), null);
  assert.equal(passengerRef(undefined), null);
  assert.equal(passengerRef(""), null);
});

test("personLabel: passengers are masked, drivers and staff are named", () => {
  const id = "aaaaaaaa-1111-2222-3333-444444444444";
  assert.equal(personLabel({ role: "passenger", fullName: "Maria Santos", id }), "aaaaaaaa");
  assert.equal(personLabel({ role: "driver", fullName: "Juan Dela Cruz", id }), "Juan Dela Cruz");
  assert.equal(personLabel({ role: "admin", fullName: "Office", id }), "Office");
  // A deleted or unnamed staff account is never shown by id.
  assert.equal(personLabel({ role: "driver", fullName: null, id }), "(no name)");
  assert.equal(personLabel({ role: null, fullName: null, id: null }), null);
});

test("roundCoord and coordinateLabel round to 3 decimals", () => {
  assert.equal(roundCoord(18.123456), 18.123);
  assert.equal(roundCoord(121.98765), 121.988);
  assert.equal(roundCoord(-0.0004), 0);
  assert.equal(coordinateLabel(18.123456, 121.98765), "18.123, 121.988");
  assert.equal(coordinateLabel(null, 121.9), null);
  assert.equal(coordinateLabel(18.1, undefined), null);
});

test("tripPlaceLabel: the terminal name wins, otherwise the point to 2 decimals, never an address", () => {
  // Same coarsening as account deletion (about 1 km).
  assert.equal(TRIP_PLACE_DECIMALS, 2);
  assert.equal(tripPlaceLabel("  Luna Terminal ", 18.123456, 121.654321), "Luna Terminal");
  assert.equal(tripPlaceLabel("", 18.123456, 121.654321), "18.12, 121.65");
  assert.equal(tripPlaceLabel("   ", 18.126, 121.655), "18.13, 121.66");
  assert.equal(tripPlaceLabel(null, 18.123456, 121.654321), "18.12, 121.65");
  assert.equal(tripPlaceLabel(undefined, null, null), null);
  // The helper takes no address: whatever a passenger typed cannot reach a
  // report through it. Its only text input is the terminal name.
  assert.equal(tripPlaceLabel.length, 3);
  const typed = "Purok 3, Bgy. Centro, house of Maria";
  for (const [terminal, lat, lon] of [[null, 18.3, 121.37], ["", 18.3, 121.37], [null, null, null]] as const) {
    const label = tripPlaceLabel(terminal, lat, lon);
    assert.notEqual(label, typed);
    assert.ok(label == null || /^-?\d+(\.\d{1,2})?, -?\d+(\.\d{1,2})?$/.test(label), String(label));
  }
});

test("formatManilaDateTime shows Manila wall time", () => {
  assert.equal(formatManilaDateTime(new Date("2027-03-10T16:30:00Z")), "2027-03-11 00:30");
});

test("capNote explains a truncated sheet and stays silent otherwise", () => {
  assert.equal(capNote("Trips", { rows: [], total: 10, truncated: false }), null);
  assert.equal(
    capNote("Trips", { rows: [1, 2], total: 61_234, truncated: true }, 50_000),
    'The "Trips" sheet shows the first 50,000 of 61,234 rows (row limit). The Summary counts every row.',
  );
});

function memorySource(rows: { id: number; order: number }[]): CappedSource<{ id: number; order: number }> & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async first(limit) {
      calls.push(`first:${limit}`);
      return [...rows].sort((a, b) => a.order - b.order || a.id - b.id).slice(0, limit);
    },
    async after(afterId, limit) {
      calls.push(`after:${afterId}:${limit}`);
      return [...rows].sort((a, b) => a.id - b.id).filter((r) => r.id > afterId).slice(0, limit);
    },
  };
}

test("loadCapped: under the cap, the sheet rows are every row and each is counted once", async () => {
  const rows = [3, 1, 2].map((id) => ({ id, order: 10 - id }));
  const source = memorySource(rows);
  const seen: number[] = [];
  const loaded = await loadCapped(source, (r) => seen.push(r.id), 5, 2);
  assert.deepEqual(loaded.rows.map((r) => r.id), [3, 2, 1]);
  assert.equal(loaded.total, 3);
  assert.equal(loaded.truncated, false);
  assert.deepEqual(seen.sort(), [1, 2, 3]);
  assert.deepEqual(source.calls, ["first:6"]);
});

test("loadCapped: over the cap, the sheet keeps the first rows in sheet order and the KPIs still see every row", async () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ id: i + 1, order: 100 - i }));
  const source = memorySource(rows);
  const seen: number[] = [];
  const loaded = await loadCapped(source, (r) => seen.push(r.id), 3, 2);
  // Sheet order is descending by id here (order = 100 - i).
  assert.deepEqual(loaded.rows.map((r) => r.id), [7, 6, 5]);
  assert.equal(loaded.total, 7);
  assert.equal(loaded.truncated, true);
  assert.deepEqual([...seen].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(new Set(seen).size, 7, "no row is counted twice");
});
