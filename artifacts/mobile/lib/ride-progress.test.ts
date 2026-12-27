import assert from "node:assert/strict";
import { test } from "node:test";
import { rememberRide, rideBarPercent, splitRoad, wayLeftText, type RideMemory } from "./ride-progress";

// Places are given in metres east and north of a corner near Pudtol.
const ORIGIN = { lat: 18.2, lon: 121.37 };
const M_LAT = (Math.PI / 180) * 6_371_000;
const M_LON = M_LAT * Math.cos((ORIGIN.lat * Math.PI) / 180);
type Spot = [east: number, north: number];
const at = ([east, north]: Spot) => ({ lat: ORIGIN.lat + north / M_LAT, lon: ORIGIN.lon + east / M_LON });

/** Google encoding, precision 5, as the server sends it. */
function encode(spots: Spot[]): string {
  let last = [0, 0];
  let out = "";
  for (const spot of spots) {
    const p = at(spot);
    const now = [Math.round(p.lat * 1e5), Math.round(p.lon * 1e5)];
    for (let i = 0; i < 2; i++) {
      const delta = now[i]! - last[i]!;
      let v = delta < 0 ? ~(delta << 1) : delta << 1;
      while (v >= 0x20) {
        out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
        v >>= 5;
      }
      out += String.fromCharCode(v + 63);
    }
    last = now;
  }
  return out;
}

const START = 1_766_700_000_000;

/**
 * A ride on one road; every call is a new position, `seconds` after the start.
 * `started`: the ride has its start time. "later": only the live stream said so far that it began.
 */
function ride(road: Spot[] | null, started: boolean | "later" = false) {
  let memory: RideMemory | null = null;
  const polyline = road && encode(road);
  return (spot: Spot | null, seconds = 0, now = started) => {
    memory = rememberRide(memory, {
      tripId: 7,
      polyline,
      startKnown: now !== "later",
      startedAt: now === true ? new Date(START).toISOString() : null,
      position: spot && { ...at(spot), ts: START + seconds * 1000 },
    });
    return memory;
  };
}

function near(actual: number | null, expected: number, slack = 3) {
  assert.ok(actual !== null && Math.abs(actual - expected) <= slack, `${actual} is not about ${expected}`);
}

const CORNER: Spot[] = [[0, 0], [3000, 0], [3000, 2000]];
const OUT_AND_BACK: Spot[] = [[0, 0], [700, 0], [2000, 0], [900, 0], [0, 0]];
/** A road of short pieces, as a winding one has them. */
const SHORT_PIECES: Spot[] = Array.from({ length: 121 }, (_, i) => [i * 25, 0]);
/** Down a hill: two long parts, 60 m apart. */
const HAIRPIN: Spot[] = [[0, 0], [600, 0], [600, 60], [0, 60]];
/** Up a mountain: ten legs of 300 m, 40 m apart, 3360 m in all. */
const HAIRPINS: Spot[] = Array.from({ length: 10 }, (_, leg): Spot[] => {
  const ends: Spot[] = [[0, leg * 40], [300, leg * 40]];
  return leg % 2 === 0 ? ends : ends.reverse();
}).flat();
/** Round the block: 2385 m, and it ends 15 m beside its start. */
const LOOP: Spot[] = [[0, 0], [600, 0], [600, 600], [0, 600], [0, 15]];
/** The place after so many metres on the road with hairpins. */
function onHairpins(driven: number): Spot {
  const leg = Math.min(9, Math.floor(driven / 340));
  const along = driven - leg * 340;
  const east = Math.min(300, along);
  return [leg % 2 === 0 ? east : 300 - east, leg * 40 + Math.max(0, along - 300)];
}

test("the way left is counted along the road, from beside it too", () => {
  const seen = ride(CORNER);
  near(seen([0, 0]).left, 5000);
  near(seen([1200, 40], 200).left, 3800);
  near(seen([1200, 40], 200).driven, 1200);
  near(seen([3030, 1400], 600).left, 600);
  near(seen([3000, 2020], 800).left, 0);
  near(ride([[0, 0], [2000, 2000]])([1056, 944]).driven, 1414, 2);
});

test("no way left without a road line, without a fresh position, or more than 100 m beside the road", () => {
  for (const road of [null, [], [[0, 0]], [[0, 0], [0, 0]]] as (Spot[] | null)[]) {
    const { left, driven } = ride(road)([0, 0]);
    assert.deepEqual([left, driven], [null, null], JSON.stringify(road));
  }
  assert.equal(ride(CORNER)(null).left, null);
  assert.equal(ride(CORNER)([1200, 105]).left, null);
  assert.equal(ride(CORNER)([-105, 0]).left, null);
  near(ride(CORNER)([1200, 95]).left, 3800);
});

test("what was driven stays known while the position is old or beside the road", () => {
  const seen = ride(CORNER);
  seen([1200, 0], 0);
  for (const spot of [null, [1500, 400]] as (Spot | null)[]) {
    const { left, driven } = seen(spot, 60);
    assert.equal(left, null);
    near(driven, 1200);
  }
  near(seen([1900, 0], 120).left, 3100);
});

test("a road driven out and back does not jump", () => {
  const seen = ride(OUT_AND_BACK);
  let last = 4000;
  for (let driven = 0; driven <= 4000; driven += 25) {
    const spot: Spot = [driven <= 2000 ? driven : 4000 - driven, driven % 50 === 0 ? 8 : -8];
    const { left } = seen(spot, driven / 5);
    // Where it turns, it takes 50 m to tell that it did.
    near(left, 4000 - driven, Math.abs(driven - 2000) <= 60 ? 105 : 3);
    assert.ok(last - left! <= 130 && last - left! >= -30, `${last} -> ${left}`);
    last = left!;
  }
});

test("where two parts of the road lie near each other, the one that fits the way so far counts", () => {
  const seen = ride(HAIRPIN);
  near(seen([350, 0], 0).driven, 350);
  // Nearer to the other part, but that one is 500 m further on.
  near(seen([380, 35], 40).driven, 380);
  near(seen([570, 0], 80).driven, 570);
  // Round the bend: the first part is nearer to the last place, but 60 m away from here.
  near(seen([530, 60], 100).driven, 730);
  near(seen([500, 25], 110).driven, 760);
});

test("opened in the middle of a road with hairpins, it begins at the place nearest to the vehicle", () => {
  for (let first = 0; first < 3360; first += 70) {
    const seen = ride(HAIRPINS);
    for (let driven = first; driven <= 3360; driven += 28) {
      near(seen(onHairpins(driven), (driven - first) / 5.6).left, 3360 - driven, 45);
    }
  }
  // 250 m after a hairpin, right on the road.
  near(ride(HAIRPINS)(onHairpins(930)).left, 2430);
});

test("the start time of the ride does not move the place where the page is opened", () => {
  // From 7 km/h, with long stops, to 45 km/h.
  for (const speed of [2, 5.6, 12.5]) {
    for (let first = 0; first < 3360; first += 70) {
      const seen = ride(HAIRPINS, true);
      near(seen(onHairpins(first), first / speed).left, 3360 - first);
      const [east, north] = onHairpins(first);
      near(ride(HAIRPINS, true)([east, north + 12], first / speed).left, 3360 - first, 45);
    }
  }
});

test("at the start of a ride a later part of the road is too far to be there already", () => {
  // It waits in a yard 22 m beside the first leg, on the side of the second.
  let seen = ride(HAIRPINS, true);
  for (const [i, spot] of ([[60, 22], [60, 22], [90, 2], [120, 0], [280, 0]] as Spot[]).entries()) {
    near(seen(spot, 5 + i * 8).driven, spot[0]);
  }
  // The end of this road is nearer than its start.
  seen = ride(LOOP, true);
  near(seen([-4, 12], 5).left, 2385, 13);
  near(seen([60, 3], 15).driven, 60);
  near(seen([600, 300], 120).driven, 900);
  // A position from just before the start.
  near(ride(LOOP, true)([-4, 12], -20).left, 2385, 13);
  // The driver had driven on before the start was pressed.
  near(ride(CORNER, true)([1200, 10], 5).driven, 1200);
});

test("no place is fixed until the start time is here; a ride that has none goes on without it", () => {
  const seen = ride(LOOP, "later");
  for (const seconds of [2, 7]) {
    const { left, driven } = seen([-4, 12], seconds);
    assert.deepEqual([left, driven], [null, null]);
  }
  near(seen([-4, 12], 7, true).left, 2385, 13);
  // The place is known by now.
  near(seen([90, 0], 20, "later").driven, 90);
  near(ride(HAIRPINS, false)(onHairpins(930)).left, 2430);
});

test("shortly before a hairpin it does not jump over to the next leg", () => {
  const seen = ride(HAIRPINS, true);
  near(seen([255, 0], 60).driven, 255);
  near(seen([260, 25], 65).driven, 260);
  near(seen([272, 4], 70).driven, 272);
  near(seen([280, 38], 90).driven, 360);
});

test("after a gap on a road with hairpins, it goes on where the vehicle can be by then", () => {
  // Two minutes at 20 km/h: 670 m.
  for (let before = 0; before <= 2600; before += 70) {
    const seen = ride(HAIRPINS);
    near(seen(onHairpins(before), 0).driven, before);
    near(seen(onHairpins(before + 670), 120).left, 3360 - before - 670);
    near(seen(onHairpins(before + 690), 124).left, 3360 - before - 690);
  }
  // It stood still all that time, and a little beside the road.
  const seen = ride(HAIRPINS);
  seen(onHairpins(900), 0);
  const [east, north] = onHairpins(900);
  near(seen([east, north + 15], 120).driven, 900);
});

test("it goes back by 50 m at most, also in small steps", () => {
  const seen = ride(SHORT_PIECES);
  seen([1000, 0], 0);
  near(seen([960, 0], 8).left, 2040);
  // Back for something forgotten: nothing is said until it is here again.
  for (const [i, east] of [940, 920, 500, 940].entries()) {
    const { left, driven } = seen([east, 0], 12 + i * 4);
    assert.equal(left, null, String(east));
    near(driven, 960);
  }
  near(seen([955, 0], 60).left, 2045);
  near(seen([1030, 0], 75).left, 1970);
});

test("a wrong position far ahead is not believed, but a long time without signal is", () => {
  const seen = ride(SHORT_PIECES);
  seen([1000, 0], 0);
  for (const east of [2800, 1250]) {
    const wrong = seen([east, 0], 5);
    assert.equal(wrong.left, null, String(east));
    near(wrong.driven, 1000);
  }
  near(seen([1050, 0], 10).left, 1950);
  near(seen([2800, 0], 190).left, 200);
});

test("the same position again changes nothing, so it can be asked while the page is drawn", () => {
  const seen = ride(OUT_AND_BACK);
  seen([1500, 0], 0);
  const first = seen([1530, 4], 6);
  assert.deepEqual(seen([1530, 4], 6), first);
  const back = seen([1400, 0], 12);
  assert.deepEqual(seen([1400, 0], 12), back);
});

test("opened on the way back, it corrects itself after 50 m", () => {
  const seen = ride(OUT_AND_BACK);
  near(seen([1950, 0], 0).left, 2050);
  near(seen([1910, 0], 8).left, 2090);
  near(seen([1880, 0], 14).left, 1880);
});

test("another ride or another road begins anew", () => {
  const start = { startKnown: true, startedAt: null };
  let memory = rememberRide(null, { ...start, tripId: 1, polyline: encode(CORNER), position: { ...at([2500, 0]), ts: 0 } });
  near(memory.driven, 2500);
  memory = rememberRide(memory, { ...start, tripId: 1, polyline: encode(CORNER), position: null });
  near(memory.driven, 2500);
  const road = encode([[0, 0], [4000, 0]]);
  assert.equal(rememberRide(memory, { ...start, tripId: 1, polyline: road, position: null }).driven, null);
  assert.equal(rememberRide(memory, { ...start, tripId: 2, polyline: encode(CORNER), position: null }).driven, null);
  near(rememberRide(memory, { ...start, tripId: 1, polyline: road, position: { ...at([100, 0]), ts: 0 } }).left, 3900);
});

test("wayLeftText: minutes and km, whole hundreds under 1 km, and the last 100 m", () => {
  assert.deepEqual(
    [5600, 3800, 1000, 960, 600, 149, 100, 99, 0].map(wayLeftText),
    [
      "About 17 min · 5.6 km left",
      "About 11 min · 3.8 km left",
      "About 3 min · 1.0 km left",
      "About 3 min · 1.0 km left",
      "About 2 min · 600 m left",
      "About 1 min · 100 m left",
      "About 1 min · 100 m left",
      "Almost there",
      "Almost there",
    ],
  );
  assert.equal(wayLeftText(25_000), "About 1 h 15 min · 25.0 km left");
});

test("the bar waits at the middle step for the first place, goes to the last one, and needs a road", () => {
  const seen = ride(CORNER);
  // Only the live stream says yet that the ride began, or the driver's phone has no signal.
  assert.equal(rideBarPercent(seen(null)), 45);
  near(rideBarPercent(seen([0, 0], 0)), 45, 0.1);
  near(rideBarPercent(seen([2500, 0], 500)), 62.5, 0.1);
  // It stays where it was.
  near(rideBarPercent(seen(null, 600)), 62.5, 0.1);
  near(rideBarPercent(seen([3000, 2000], 1000)), 80, 0.1);
  assert.equal(rideBarPercent({ ...seen(null, 1001), road: null }), null);
});

test("splitRoad: the driven part and the rest meet in one point", () => {
  const road = CORNER.map(at).map(({ lat, lon }) => ({ latitude: lat, longitude: lon }));
  const metres = (points: { latitude: number; longitude: number }[]) =>
    points.map((p) => [
      Math.round((p.longitude - ORIGIN.lon) * M_LON),
      Math.round((p.latitude - ORIGIN.lat) * M_LAT),
    ]);
  const split = (driven: number | null) => splitRoad(road, driven).map(metres);
  assert.deepEqual(split(1200), [[[0, 0], [1200, 0]], [[1200, 0], [3000, 0], [3000, 2000]]]);
  assert.deepEqual(split(3500), [[[0, 0], [3000, 0], [3000, 500]], [[3000, 500], [3000, 2000]]]);
  assert.deepEqual(split(null), [[], CORNER]);
  assert.deepEqual(split(0), [[], CORNER]);
  assert.deepEqual(split(9999), [CORNER, []]);
  assert.deepEqual(splitRoad([], 500), [[], []]);
});
