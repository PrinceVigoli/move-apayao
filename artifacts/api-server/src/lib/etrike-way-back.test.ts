import assert from "node:assert/strict";
import test from "node:test";
import { advanceProgress, loopLine, type EtrikeProgress } from "./etrike";
import { legAt, nextStopIds } from "./etrike-way-back";
import { builtLine } from "./road-line";

// When near a stop is at that stop, on a road that comes by it twice. Places are metres east and north of C.
type XY = readonly [number, number];
const place = ([x, y]: XY) => ({ lat: 18.33 + y / 111_195, lon: 121.37 + x / (111_195 * Math.cos((18.33 * Math.PI) / 180)) });
const R = { id: 9, stopsVersion: 3 };
type Stops = ReturnType<typeof route>;
const route = (places: Record<string, XY>) => Object.entries(places)
  .map(([name, xy], i) => ({ id: i + 1, name, ...place(xy), isEnd: false, legSecondsToNext: null, legMetersToNext: null }));
const roadOf = (corners: XY[], stops: Stops) => {
  const line = loopLine(builtLine(corners.map(place))!.polyline, stops);
  assert.ok(line);
  return line;
};
/** A place every `stepM` metres along a way, 30 m is 5 s at 22 km/h. */
function along(corners: XY[], stepM = 30): XY[] {
  const places: XY[] = [];
  let over = 0;
  corners.slice(1).forEach(([x2, y2], i) => {
    const [x1, y1] = corners[i]!;
    const length = Math.hypot(x2 - x1, y2 - y1);
    let m = over;
    for (; m < length; m += stepM) places.push([x1 + ((x2 - x1) * m) / length, y1 + ((y2 - y1) * m) / length]);
    over = m - length;
  });
  return [...places, corners.at(-1)!];
}
const after = (lastStopId: number, more: Partial<EtrikeProgress> = {}): EtrikeProgress => ({ routeId: 9, stopsVersion: 3, lastStopId, lastStopAtMs: 0, ...more });

/**
 * Drives, with a position every 5 s, as noteEtrikePosition keeps the progress. `agoS`: how old the position was when it was
 * sent; `full`: Full was on then; `from` null: a new start of duty.
 */
type Position = { at: XY; agoS?: number; full?: boolean };
function drive(stops: Stops, line: ReturnType<typeof loopLine>, places: (XY | Position)[], from: EtrikeProgress | null = after(2)) {
  let progress = from!;
  const reached: string[] = [];
  const unseen: string[] = [];
  /** The last stop each time it changed, also when they go on from one before. */
  const lasts: string[] = [];
  /** Each time they went on from a stop before: what is known then, and where they came back from. */
  const wentOn: Pick<ReturnType<typeof advanceProgress>, "from" | "wentBackTo">[] = [];
  places.forEach((p, i) => {
    const { at: xy, agoS = 0, full = false }: Position = "length" in p ? { at: p } : p;
    const atMs = (i + 1) * 5_000 - agoS * 1000;
    const q = advanceProgress(progress, R, stops, place(xy), atMs, line, full);
    if (q.from && q.from.lastStopId !== progress?.lastStopId) lasts.push(stops[q.from.lastStopId! - 1]!.name);
    if (q.from) wentOn.push({ from: q.from, wentBackTo: q.wentBackTo });
    progress = { ...q.progress, newestAtMs: Math.max(atMs, progress?.newestAtMs ?? 0), ...(full && { wasFull: true as const }) };
    if (q.reachedStopId === null) return;
    lasts.push(stops[q.reachedStopId - 1]!.name);
    reached.push(stops[q.reachedStopId - 1]!.name);
    if (q.nextUnseen) unseen.push(reached.at(-1)!);
  });
  return { reached: reached.join(" "), unseen: unseen.join(" "), lasts: lasts.join(" "), progress, wentOn };
}

/** A straight road east from A over B and C to the turning place D, and back. C2 is `c2` metres after C, on the other side. */
const straight = (d: number, c2: number) => route({ A: [-900, 8], B: [-500, -8], C: [0, -8], D: [d, 8], C2: [c2, 8], B2: [-500, 8] });
const straightRoad = (d: number, stops: Stops) => roadOf([[-900, 0], [d, 0], [-900, 0]], stops);
const outAndBack = (d: number, stepM = 30) => along([[-300, 0], [d, 0], [-560, 0]], stepM);

test("the stop across the road waits for the way back, also far after the last stop", () => {
  for (const c2 of [-400, -200, 0, 80, 200, 400]) {
    for (const stepM of [30, 60]) {
      const stops = straight(600, c2);
      for (const line of [straightRoad(600, stops), null]) {
        assert.equal(drive(stops, line, outAndBack(600, stepM)).reached, "C D C2 B2", `C2 ${c2} m after C, every ${stepM} m, ${line ? "with" : "without"} the road`);
      }
    }
  }
});

test("a road that first leads away from the turning place is not a way back", () => {
  // Down 400 m, then left and up to D.
  const stops = route({ A: [-900, 8], B: [-500, -8], C: [0, -8], D: [-300, 300], C2: [8, -200], B2: [-500, 8] });
  const way: XY[] = [[0, 0], [0, -400], [-300, -400], [-300, 300]];
  const line = roadOf([[-900, 0], ...way, ...way.slice(0, -1).reverse(), [-900, 0]], stops);
  assert.equal(drive(stops, line, along([[-300, 0], ...way, ...way.slice(0, -1).reverse(), [-560, 0]])).reached, "C D C2 B2");
});

test("a stop in a parallel street waits for the way back", () => {
  for (const streetM of [40, 90]) {
    const stops = route({ A: [-900, 0], B: [-500, 0], C: [0, 0], D: [600, 0], C2: [250, streetM], B2: [-500, streetM] });
    const back: XY[] = [[600, 0], [600, streetM], [-900, streetM]];
    const line = roadOf([[-900, 0], ...back, [-900, 0]], stops);
    assert.equal(drive(stops, line, along([[-300, 0], ...back.slice(0, 2), [-560, streetM]])).reached, "C D C2 B2", `${streetM} m away`);
  }
});

test("a round loop that crosses near the stop after next: with the next stop unseen it goes on after the crossing", () => {
  // From C east to D and round over the north, then south across the first road, with C2 just after the crossing.
  const way: XY[] = [[0, 0], [900, 0], [900, 500], [300, 500], [300, -600], [-500, -600]];
  const stops = route({ A: [-900, 0], B: [-500, 0], C: [0, 0], D: [900, 300], C2: [300, -40], B2: [0, -600] });
  const line = roadOf([[-900, 0], ...way, [-900, -600], [-900, 0]], stops);
  const places = along([[-300, 0], ...way]);
  assert.equal(drive(stops, line, places).reached, "C D C2 B2");
  const hidden = drive(stops, line, places.filter(([x, y]) => Math.hypot(x - 900, y - 300) > 150));
  assert.deepEqual([hidden.reached, hidden.unseen], ["C C2 B2", "C2"]);
});

test("two stops of the way back beside the way there: none counts early, and none holds the e-trike up", () => {
  const stops = route({ A: [-900, 8], B: [-500, -8], C: [0, -8], D: [800, 8], E2: [500, 8], C2: [250, 8], B2: [-500, 8] });
  const line = straightRoad(800, stops);
  assert.equal(drive(stops, line, outAndBack(800)).reached, "C D E2 C2 B2");
  // Turned half-way, before E2.
  assert.equal(drive(stops, line, outAndBack(400)).reached, "C C2 B2");
  // From C to B2 only one place is seen.
  assert.equal(drive(stops, line, [...along([[-60, 0], [700, 0]]), [-250, 0], [-300, 0], ...along([[-450, 0], [-560, 0]])]).reached.split(" ").at(-1), "B2");
});

test("one jump of the signal is not a way back, to the side or along the road", () => {
  const stops = straight(600, 200);
  const line = straightRoad(600, stops);
  const places = outAndBack(600);
  const first = places.findIndex(([x]) => x >= 0);
  for (let i = first; i < first + 19; i++) {
    for (const [dx, dy] of [[0, 130], [0, -130], [130, 0], [-130, 0]]) {
      const jumped = places.map(([x, y], j): XY => (j === i ? [x + dx!, y + dy!] : [x, y]));
      assert.equal(drive(stops, line, jumped).reached, "C D C2 B2", `at ${places[i]![0]} m by ${dx}, ${dy}`);
    }
  }
});

test("four minutes at the last stop, with a weak signal, are not a way back", () => {
  const stops = straight(600, 80);
  const places = outAndBack(600);
  const first = places.findIndex(([x]) => x >= 0);
  const pause = Array.from({ length: 48 }, (_, i): XY => [40 * Math.sin(i * 2.4), 40 * Math.cos(i * 1.7)]);
  for (const line of [straightRoad(600, stops), null]) {
    assert.equal(drive(stops, line, [...places.slice(0, first), ...pause, ...places.slice(first)]).reached, "C D C2 B2");
  }
});

test("a side street and back is not a way back", () => {
  const stops = straight(600, 80);
  const line = straightRoad(600, stops);
  const way: XY[] = [[-300, 0], [0, 0], [0, -200], [0, 0], [600, 0], [-560, 0]];
  assert.equal(drive(stops, line, along(way)).reached, "C D C2 B2");
});

test("they turned half-way: the stop across the road counts, and the next stop is not one they were at", () => {
  for (const line of [true, false]) {
    const stops = straight(900, 80);
    const turned = drive(stops, line ? straightRoad(900, stops) : null, outAndBack(400));
    assert.deepEqual([turned.reached, turned.unseen], ["C C2 B2", "C2"]);
  }
});

test("back behind the last stop, for fuel or someone they forgot, and then on is not the way back", () => {
  for (const c2 of [-80, -40, 0, 80, 200]) {
    const stops = straight(600, c2);
    for (const line of [straightRoad(600, stops), null]) {
      // Only the road tells this from a turn just after C.
      if (!line && c2 < -40) continue;
      for (const backM of [130, 150, 170, 250]) {
        const { reached } = drive(stops, line, along([[-300, 0], [0, 0], [-backM, 0], [600, 0], [-560, 0]]));
        assert.equal(reached, "C D C2 B2", `C2 ${c2} m after C, ${backM} m back, ${line ? "with" : "without"} the road`);
      }
    }
  }
});

test("back to the last stop itself for someone, and then on: that looks like the way back, but the next stop still counts", () => {
  for (const c2 of [-30, 0, 80]) {
    const stops = straight(600, c2);
    for (const line of [straightRoad(600, stops), null]) {
      const { reached } = drive(stops, line, along([[-300, 0], [200, 0], [0, 0], [600, 0], [-560, 0]]));
      assert.equal(reached, "C C2 D C2 B2", `C2 ${c2} m after C, ${line ? "with" : "without"} the road`);
    }
  }
  // The road doubles back 80 m beside the way that came, so going back behind C looks like the way back, too.
  const road: XY[] = [[-600, 0], [60, 0], [60, 80], [-600, 80], [-600, 600]];
  const stops = route({ A: [-600, -8], B: [-400, -8], C: [0, -8], D: [-608, 550], C2: [0, 8], B2: [-400, 8] });
  const { reached } = drive(stops, roadOf([...road, ...[...road].reverse()], stops), along([[-500, 0], [0, 0], [-180, 0], ...road.slice(1)]));
  assert.equal(reached, "C C2 D");
});

test("100 m on towards the next stop again, they go on from the last one; one position there, or a stop behind it, is no reason", () => {
  for (const line of [straightRoad(600, straight(600, 0)), null]) {
    const stops = straight(600, 0);
    const turned = drive(stops, line, along([[0, 0], [200, 0], [0, 0]]), after(3));
    assert.equal(turned.lasts, "C2");
    assert.equal(turned.progress.openWay?.lastStopId, 3);
    const on = (places: XY[]) => drive(stops, line, places, { ...turned.progress, lastStopAtMs: 0, newestAtMs: 0 });
    assert.equal(on([[70, 0], [130, 0]]).lasts, "", "one position is far enough");
    assert.equal(on([[70, 0], [130, 0], [160, 0]]).lasts, "C");
    assert.equal(on([[130, 0], [0, 0], [130, 0], [0, 0]]).lasts, "", "a jump of the signal, twice");
    // Nobody saw them until they are at the next stop.
    const gap = on([[590, 0]]);
    assert.deepEqual([gap.lasts, gap.unseen, gap.progress.openWay], ["C D", "", undefined]);
    // The way back: from the stop behind the last one they may still come again, from the one after it no more.
    const back = on(along([[0, 0], [-500, 0]]));
    assert.deepEqual([back.lasts, back.progress.openWay?.leftM, back.progress.openWay?.farthestM], ["B2", undefined, undefined]);
    assert.equal(on(along([[0, 0], [-500, 0], [600, 0], [-560, 0]])).lasts, "B2 C D C2 B2");
    const over = on(along([[0, 0], [-900, 0]]));
    assert.deepEqual([over.lasts, over.progress.openWay], ["B2 A", undefined]);
  }
});

test("standing at the stop across the road, or on the way back from it, nobody goes on to the next stop", () => {
  const stops = straight(600, 0);
  const line = straightRoad(600, stops);
  const shaky = Array.from({ length: 40 }, (_, i): XY => [(i * 7) % 31 - 15, (i * 5) % 23 - 11]);
  const { lasts, progress } = drive(stops, line, [...along([[-300, 0], [300, 0], [0, 0]]), ...shaky]);
  assert.equal(lasts, "C C2");
  assert.deepEqual(nextStopIds(progress.wayBack, legAt(stops, line, 5)), [6], "whose people they may be near");
  // They are 300 m past the last stop, turn for something there, and drive on: still the way back.
  assert.equal(drive(stops, line, along([[-300, 0], [300, 0], [-300, 0], [0, 0], [-560, 0]])).lasts, "C C2 B2");
  // The road first leads away from the turning place, so on the way back it comes nearer in a straight line.
  const bent = route({ A: [-900, 8], B: [-500, -8], C: [0, -8], D: [-300, 300], C2: [8, -200], B2: [-500, 8] });
  const way: XY[] = [[0, 0], [0, -400], [-300, -400], [-300, 300]];
  const road = roadOf([[-900, 0], ...way, ...way.slice(0, -1).reverse(), [-900, 0]], bent);
  assert.equal(drive(bent, road, along([[-300, 0], [0, 0], [0, -400], [-200, -400], [0, -400], [0, 0], [-560, 0]])).lasts, "C C2 B2");
  assert.equal(drive(bent, road, along([[-300, 0], [0, 0], [0, -400], [-200, -400], [0, -400], ...way])).lasts, "C C2 C D");
});

test("back past the last stop to one close behind it, and then on: they go on from the last one", () => {
  // Stops 250 m apart, as in town: from C back to B, where the stop across the road counts.
  const stops = route({ A: [-610, 8], Z: [-250, -8], B: [0, -8], C: [250, -8], D: [800, 8], C2: [250, 8], B2: [0, 8], Z2: [-250, 8] });
  for (const line of [roadOf([[-610, 0], [850, 0], [-610, 0]], stops), null]) {
    for (const backM of [200, 300]) {
      assert.equal(drive(stops, line, along([[-60, 0], [250, 0], [250 - backM, 0], [850, 0], [-300, 0]]), after(2)).lasts, "B C B2 C D C2 B2 Z2", `${backM} m back`);
    }
  }
});

test("where the road back crosses the way to the turning stop, they are not on that way again", () => {
  const stops = route({ A: [-900, 8], B: [-500, -8], C: [0, -8], D: [600, 8], C2: [0, 8], B2: [300, -400] });
  const back: XY[] = [[-200, 0], [-200, 300], [300, 300], [300, 0], [300, -400]];
  const line = roadOf([[-900, 0], [600, 0], ...back, [-900, -400], [-900, 0]], stops);
  const atCrossing = Array.from({ length: 12 }, (_, i): XY => [300 + (i * 7) % 31 - 15, (i * 5) % 23 - 11]);
  const places = [...along([[-300, 0], [300, 0], ...back.slice(0, 4)]), ...atCrossing, ...along(back.slice(3))];
  assert.equal(drive(stops, line, places).lasts, "C C2 B2");
});

test("stops that nobody saw them at do not count when they come by them on the way back", () => {
  // Stops on one side only. E lies beside the way to C, which goes into a side street and out again.
  const stops = route({ A: [-600, -8], B: [0, -8], C: [330, -8], E: [395, -8], F: [900, 8] });
  const line = roadOf([[-600, 0], [300, 0], [300, 250], [300, 0], [900, 0], [-600, 0]], stops);
  assert.equal(drive(stops, line, [...along([[0, 0], [100, 0]]), ...along([[500, 0], [900, 0], [-600, 0]])]).lasts, "F A");
});

test("a side street that they drive into both ways: a stop in it that nobody saw them at does not count on the way back", () => {
  const stops = route({ A: [-600, -8], B: [0, -8], C: [308, 240], E: [292, 100], F: [900, 8] });
  const line = roadOf([[-600, 0], [300, 0], [300, 250], [300, 0], [900, 0], [300, 0], [300, 250], [300, 0], [-600, 0]], stops);
  const wayBack: XY[] = [[450, 0], [900, 0], [300, 0], [300, 250], [300, 0], [-600, 0]];
  assert.equal(drive(stops, line, [...along([[0, 0], [150, 0]]), ...along(wayBack)]).lasts, "F A");
});

test("with two stops of the way back beside the way there, it stays open after both", () => {
  const stops = route({ A: [-900, 8], B: [-500, -8], C: [0, -8], D: [800, 8], E2: [150, 8], C2: [0, 8], B2: [-500, 8] });
  for (const line of [straightRoad(800, stops), null]) {
    assert.equal(drive(stops, line, along([[-300, 0], [300, 0], [0, 0], [800, 0], [-560, 0]])).lasts, "C E2 C2 C D E2 C2 B2");
    assert.equal(drive(stops, line, along([[-300, 0], [350, 0], [150, 0], [800, 0], [-560, 0]])).lasts, "C E2 C D E2 C2 B2");
    assert.equal(drive(stops, line, along([[-300, 0], [300, 0], [-560, 0]])).lasts, "C E2 C2 B2");
  }
});

test("a turning stop in a parallel street of the way back is not the next stop again", () => {
  const road: XY[] = [[-900, 0], [300, 0], [300, 50], [-180, 50]];
  const stops = route({ A: [-900, 8], B: [-500, -8], C: [0, -8], D: [-180, 50], C2: [0, 8], B2: [-220, 8] });
  const line = roadOf([...road, ...[...road].reverse()], stops);
  assert.equal(drive(stops, line, along([[0, 0], [210, 0], [-400, 0]]), after(3)).lasts, "C2 B2");
  assert.equal(drive(stops, line, along([[0, 0], [210, 0], [0, 0], ...road.slice(1)]), after(3)).lasts, "C2 C D");
});

test("one stop for both ways: back to it for someone and on, also without a signal until the end", () => {
  const stops = route({ A: [-600, 0], M: [0, -8], D: [500, -8] });
  for (const line of [roadOf([[-600, 0], [500, 0], [-600, 0]], stops), null]) {
    const back = along([[500, 0], [-190, 0], [0, 0]]);
    assert.equal(drive(stops, line, [...back, ...along([[0, 0], [-600, 0]])], after(3)).lasts, "M D A");
    assert.equal(drive(stops, line, [...back, [-570, 0]], after(3)).lasts, "M D A");
    assert.equal(drive(stops, line, [...back, ...along([[0, 0], [500, 0]])], after(3)).lasts, "M D");
  }
});

test("ten minutes and more where the stops of both directions are: they are still at the same one", () => {
  const stops = straight(600, 0);
  // Each position is a few metres off, and most of them are nearer to the stop across the road.
  const stand = Array.from({ length: 150 }, (_, i): XY => [(i * 7) % 31 - 15, (i * 5) % 11 - 2]);
  const there = [...along([[-300, 0], [0, 0]]), ...stand];
  const back = [...along([[-300, 0], [300, 0], [0, 0]]), ...stand];
  for (const line of [straightRoad(600, stops), null]) {
    assert.equal(drive(stops, line, [...there, ...along([[0, 0], [600, 0], [-560, 0]])]).lasts, "C D C2 B2");
    assert.equal(drive(stops, line, [...there, ...along([[0, 0], [-560, 0]])]).lasts, "C B2", "they turned there");
    assert.equal(drive(stops, line, [...back, ...along([[0, 0], [600, 0], [-560, 0]])]).lasts, "C C2 C D C2 B2", "they went back for someone");
    assert.equal(drive(stops, line, [...back, ...along([[0, 0], [-560, 0]])]).lasts, "C C2 B2", "they turned before D");
    // They were away: after ten minutes nobody knows where they go.
    const { progress } = drive(stops, line, [...along([[-300, 0], [200, 0]]), ...Array.from({ length: 125 }, (): XY => [200, 0]), [0, 5]]);
    assert.deepEqual([progress.lastStopId, progress.unsure], [5, true]);
  }
});

test("a start where the stops of both directions are: at which one shows when they drive to the turning stop", () => {
  const stops = straight(600, 0);
  for (const line of [straightRoad(600, stops), null]) {
    const start = (at: XY, ...way: XY[]) => drive(stops, line, [at, at, ...along([[at[0], 0], ...way])], null);
    for (const [y, first, back] of [[-3, "C", "B"], [3, "C2", "B2"]] as const) {
      const toD = start([0, y], [600, 0], [-560, 0]);
      assert.equal(toD.lasts, first === "C" ? "C D C2 B2" : "C2 C D C2 B2", "to D");
      assert.equal(start([0, y], [-900, 0]).lasts, first === "C" ? "C C2 B2 A" : "C2 B2 A", "to A");
      assert.equal(start([-500, y], [-900, 0], [-300, 0]).lasts, back === "B2" ? "B2 A B" : "B B2 A B", "from the other end's side to A");
      assert.equal(start([-500, y], [300, 0]).lasts, back === "B2" ? "B2 B C" : "B C", "and to C");
      assert.equal(toD.progress.unsure, undefined);
      for (const { from } of toD.wentOn) assert.equal(from?.unsure, undefined);
    }
  }
});

test("a start in the middle of a road used both ways, with no stop across it: which way they drive shows after some 100 m", () => {
  const stops = route({ A: [-900, 8], B: [-500, -8], C: [0, -8], D: [900, 8], C2: [300, 8], B2: [-250, 8] });
  const start = (x: number, ...way: XY[]) => drive(stops, straightRoad(900, stops), [[x, 0], [x + 3, 0], ...along([[x, 0], ...way])], null);
  assert.equal(start(0, [900, 0], [-900, 0]).lasts, "C D C2 B2 A");
  assert.equal(start(300, [-900, 0]).lasts, "C2 B2 A");
  assert.equal(start(300, [900, 0], [-900, 0]).lasts, "C2 C D C2 B2 A");
  const home = start(0, [-900, 0]);
  assert.equal(home.lasts, "C C2 B2 A");
  // They did not come by those who wait between C2 and C: as if they had been Full there.
  const { from, wentBackTo } = home.wentOn[0]!;
  assert.deepEqual([from?.lastStopId, from?.wasFull, from?.unsure, wentBackTo], [5, true, undefined, { ...place([0, 0]), atMs: 15_000, leftM: 253 }]);
  // A stop so near that they are past it before two positions say so.
  const near = route({ A: [-900, 8], B: [-500, -8], C: [0, -8], D: [900, 8], C2: [300, 8], B2: [-130, 8] });
  assert.equal(drive(near, straightRoad(900, near), [[0, 0], [3, 0], ...along([[0, 0], [-900, 0]], 80)], null).lasts, "C C2 A");
});

/** Standing at one place, 5 s for each position. */
const stand = (xy: XY, count: number): XY[] => Array.from({ length: count }, () => xy);

test("a start where the stop across the road comes a little earlier: the other one is still ahead", () => {
  const stops = route({ A: [-900, -8], B: [-500, -8], C: [0, -8], D: [600, 0], C2: [-15, 8], B2: [-515, 8] });
  for (const x of [-255, -245, -225, -215, -70]) {
    assert.equal(drive(stops, straightRoad(600, stops), along([[x, 0], [600, 0], [-900, 0]]), null).lasts, "C2 C D C2 B2 A", `from ${x} m`);
  }
  // The stop less than 100 m ahead is the turning stop here: the other way is the one that leads there.
  const beforeD = straight(600, 520);
  for (const x of [505, 520, 535]) {
    assert.equal(drive(beforeD, straightRoad(600, beforeD), along([[x, 0], [600, 0], [-900, 0]]), null).lasts, "C2 C D C2 B2 A", `from ${x} m`);
  }
});

test("a start with the stop across the road 95 m before it: a few metres forward do not say that they drive out", () => {
  const stops = route({ A: [-900, -8], B: [-500, -8], C: [0, -8], D: [900, 0], C2: [-95, 8], B2: [-500, 8] });
  const { lasts, wentOn } = drive(stops, straightRoad(900, stops), [...stand([2, 3], 2), ...stand([8, 3], 12), ...along([[8, 3], [-880, 3]])], null);
  assert.equal(lasts, "C C2 B2 A");
  assert.deepEqual(wentOn.map(({ from }) => from?.lastStopId), [5], "nobody at C is told");
});

test("a start, then more than 100 m back for someone, and on: both ways stay open until a stop from which they cannot come back", () => {
  for (const c2 of [0, 300]) {
    const stops = straight(900, c2);
    const trip = (y: number, back: number, ...way: XY[]) => drive(stops, straightRoad(900, stops),
      [...stand([y > 0 ? c2 : 0, y], 4), ...along([[y > 0 ? c2 : 0, 0], [back, 0]]), ...stand([back, 0], 4), ...along([[back, 0], ...way])], null).lasts;
    assert.equal(trip(-3, -150, [900, 0], [-900, 0]), "C C2 C D C2 B2 A", `C2 at ${c2} m`);
    assert.equal(trip(3, c2 + 150, [-900, 0]), "C2 C C2 B2 A", `C2 at ${c2} m, first out`);
  }
  // The next stop is so near that they are there before 100 m show which way they went.
  const stops = route({ A: [-900, 8], B: [-14, -8], C: [207, -8], D: [900, 8], C2: [233, 8], B2: [0, 8] });
  for (const stepM of [30, 35]) {
    const places = [[37, 0] as const, ...along([[37, 0], [237, 0]], stepM), ...stand([237, 0], 4), ...along([[237, 0], [-900, 0]])];
    assert.equal(drive(stops, straightRoad(900, stops), places, null).lasts, "B2 B C B2 A", `every ${stepM} m`);
  }
  // B2 counts where it shows that they went that way: from then on only that one is known.
  const near = route({ A: [-900, 8], B: [-500, -8], C: [0, -8], D: [900, 8], C2: [300, 8], B2: [-170, 8] });
  const home = drive(near, straightRoad(900, near), [...stand([0, 0], 4), ...along([[0, 0], [-180, 0]], 60)], null);
  assert.deepEqual([home.lasts, home.progress.openWay], ["C C2 B2", undefined]);
});

test("a start where nobody knows which way: whoever waits there is served when they were there with a place", () => {
  const stops = straight(900, 300);
  /** 12 positions at C and then to D: Full where `isFull` says so. */
  const start = (isFull: (i: number) => boolean) => {
    const places = [...stand([0, 0], 12), ...along([[0, 0], [900, 0]])];
    const { lasts, wentOn } = drive(stops, straightRoad(900, stops), places.map((at, i) => ({ at, full: isFull(i) })), null);
    assert.equal(lasts, "C D");
    const { from, wentBackTo } = wentOn[0]!;
    return { atMs: wentBackTo?.atMs, seen: from?.seen !== undefined && from.seen === wentBackTo };
  };
  // They were last within 60 m of C 30 m on the way, and all the way they had a place.
  assert.deepEqual(start(() => false), { atMs: 70_000, seen: true });
  assert.deepEqual(start((i) => i >= 6), { atMs: 30_000, seen: false }, "people got on, and it was Full");
  assert.deepEqual(start((i) => i < 6), { atMs: 70_000, seen: false }, "it came Full, and people got off");
  assert.deepEqual(start(() => true), { atMs: undefined, seen: false }, "Full all the time");
});

test("a start just before the stop and five minutes at it: the first place stays, with when they were last near it and when last at the stop", () => {
  const stops = straight(900, 300);
  // 45, 25 and 5 m before C, and then at it.
  const places = [...along([[-45, 0], [0, 0]], 20), ...stand([0, 0], 60), ...along([[0, 0], [900, 0]])];
  const start = (positions: (XY | Position)[]) => {
    const { lasts, wentOn } = drive(stops, straightRoad(900, stops), positions, null);
    assert.deepEqual([lasts, wentOn.length], ["C D", 1]);
    return wentOn[0]!.wentBackTo;
  };
  const first = { ...place([-45, 0]), nearMs: 10_000, atMs: 330_000 };
  assert.deepEqual(start(places), first);
  // A late position beside the first place, in the middle of the stand, changes nothing.
  assert.deepEqual(start(places.map((at, i) => (i === 34 ? { at: [-45, 0], agoS: 45 } : at))), first);
  // Full at first: then it is the first place where they were not.
  assert.deepEqual(start(places.map((at, i) => ({ at, full: i < 1 }))), { ...place([-25, 0]), nearMs: 325_000, atMs: 330_000 });
});

test("a start and more than ten minutes there: the other way is still open", () => {
  const stops = straight(900, 300);
  const home = drive(stops, straightRoad(900, stops), [...stand([0, 0], 140), ...along([[0, 0], [-250, 0]])], null);
  assert.deepEqual([home.lasts, home.progress.lastStopId], ["C C2", 5]);
  assert.equal(drive(stops, straightRoad(900, stops), [...stand([0, 0], 140), ...along([[0, 0], [900, 0], [-900, 0]])], null).lasts, "C D C2 B2 A");
});

test("a start, and the next stop passes unseen: the one after it says as well at which one they were", () => {
  const stops = route({ A: [-900, 8], B: [-500, -8], C: [-150, -8], E: [250, -8], D: [900, 8], C2: [300, 8], B2: [-300, 8] });
  const { lasts, wentOn } = drive(stops, straightRoad(900, stops), [...stand([-500, 0], 4), ...along([[202, 0], [900, 0]])], null);
  assert.equal(lasts, "B E D");
  assert.deepEqual([wentOn[0]?.from?.lastStopId, wentOn[0]?.wentBackTo], [2, { ...place([-500, 0]), nearMs: 20_000, atMs: 20_000 }]);
});

test("a start before the first stop of the other way, without a road line: at the stop across the road nobody is told", () => {
  const stops = route({ A: [0, 8], B: [270, -8], C: [500, -8], D: [900, 8], C2: [480, 8], B2: [220, 8] });
  const { lasts, wentOn } = drive(stops, null, [...stand([165, 0], 4), ...along([[165, 0], [900, 0]])], null);
  assert.equal(lasts, "B2 B C D");
  assert.deepEqual(wentOn, []);
});

test("a start, without a road line, and no signal until the turning stop: a stop of both ways does not say at which one they were", () => {
  const stops = route({ A: [0, -8], B: [460, -8], C: [880, -8], D: [1290, 0], C2: [880, 8], B2: [490, 8] });
  const { lasts, wentOn } = drive(stops, null, [...stand([498, -3], 4), ...stand([1285, -3], 4), ...along([[1285, 3], [20, 3]])], null);
  assert.equal(lasts, "B2 D C2 B2 A");
  assert.deepEqual(wentOn, [], "nobody at B2 is told");
});

test("a start at a sharp bend, without a road line: the way out and the way home lead to the same side, and both are known", () => {
  const stops = route({ A: [0, 0], B: [380, 264], C: [444, 525], D: [550, 306], C2: [451, 541], B2: [368, 269] });
  const places = [...stand([450, 537], 4), ...along([[450, 537], [550, 306]]), ...stand([550, 306], 4), ...along([[550, 306], [451, 541], [368, 269], [10, 0]])];
  assert.equal(drive(stops, null, places, null).lasts, "C2 C D C2 B2 A");
});

test("a start at a sharp bend, without a road line: on the way home they come nearer to the turning stop as well, and that says nothing", () => {
  const stops = route({ A: [-259, -966], B: [-137, -483], C: [-7, 4], D: [129, -483], C2: [7, 8], B2: [-121, -483] });
  const begin = stand([7, 10], 4);
  const home = drive(stops, null, [...begin, ...along([[7, 10], [-121, -483]]), ...stand([-121, -483], 2), ...along([[-121, -483], [-259, -966]])], null);
  assert.equal(home.lasts, "C2 B2 A");
  assert.deepEqual(home.wentOn.map(({ from }) => stops[from!.lastStopId! - 1]!.name), ["C2"], "who waits at C2 is told, nobody at C");
  const out = drive(stops, null, [...begin, ...along([[7, 10], [129, -483]]), ...stand([129, -483], 2), ...along([[129, -483], [7, 8], [-121, -483], [-259, -966]])], null);
  assert.equal(out.lasts, "C2 C D C2 B2 A");
});

test("a start beside two stops from which the ways lead to the same side: the next stop says at which one they were", () => {
  const stops = route({ A: [0, 0], B: [600, 0], C: [600, 400], D: [-300, 400], E: [0, 40], F: [560, 45], G: [560, -300], H: [-300, -300] });
  const corners: XY[] = [[0, 0], [600, 0], [600, 400], [-300, 400], [-300, 40], [560, 40], [560, -300], [-300, -300], [0, 0]];
  for (const line of [roadOf(corners, stops), null]) {
    const start = (y: number) => drive(stops, line, along([[0, y], [560, y], [560, y === 0 ? 0 : -300]]), null).lasts;
    assert.equal(start(0), "A B", line ? "with the road" : "without");
    assert.equal(start(40), "E F G", line ? "with the road" : "without");
  }
});

test("they went back for someone and drive on: known is where they were then, and whether they were Full", () => {
  const stops = straight(900, 400);
  const line = straightRoad(900, stops);
  /** From C to 700 m, back to `backM`, 20 s there, and on, past C2. `isFull(i, there)`: at position i, the `there`th since they are there. */
  const goBack = (backM: number, isFull: (i: number, there: number) => boolean) => {
    const [out, stand, on] = [along([[0, 0], [700, 0], [backM, 0]]), Array.from({ length: 4 }, (_, i): XY => [backM + i, 0]), along([[backM + 30, 0], [600, 0]])];
    const places = [...out, ...stand, ...on];
    const { lasts, wentOn } = drive(stops, line, places.map((at, i) => ({ at, ...(isFull(i, i - out.length) && { full: true as const }) })), after(3));
    assert.equal(lasts, "C2 C");
    const { from, wentBackTo } = wentOn[0]!;
    return { went: wentBackTo && [Math.round((wentBackTo.lon - place([0, 0]).lon) / (place([1, 0]).lon - place([0, 0]).lon)), wentBackTo.atMs / 5_000 - 1 - out.length],
      seen: from?.seen?.atMs === wentBackTo?.atMs && from?.seen !== undefined, wasFull: from?.wasFull, atC: from?.lastStopAtMs };
  };
  // The last of the four positions there, 3 m further on.
  assert.deepEqual(goBack(200, () => false), { went: [203, 3], seen: true, wasFull: undefined, atC: 0 });
  // Someone gets on, and they are Full from the third one on: nobody after that is theirs.
  assert.deepEqual(goBack(200, (_, there) => there >= 2), { went: [201, 1], seen: false, wasFull: true, atC: 0 });
  // Full from C until they are back: who waited before D saw a Full e-trike.
  assert.deepEqual(goBack(200, (_, there) => there < 1), { went: [203, 3], seen: true, wasFull: true, atC: 0 });
  // The same, but they were at C again with a place.
  const { wasFull, atC } = goBack(20, (_, there) => there < 1);
  assert.deepEqual([wasFull, atC! > 0], [undefined, true]);
  // Full all the time.
  assert.deepEqual(goBack(200, () => true), { went: undefined, seen: false, wasFull: true, atC: 0 });
});

test("the way back comes by the turning stop once more: that is no way to it", () => {
  // Round the corner and back one street further, with two stops there. Nobody sees them near D on the way out.
  const road: XY[] = [[-900, 0], [300, 0], [300, 80], [-60, 80]];
  const stops = route({ A: [-900, -8], B: [-450, -8], C: [0, -8], D: [300, 40], E: [130, 88], F: [-60, 80], C2: [-100, 8], B2: [-500, 8] });
  const line = roadOf([...road, ...[...road].reverse()], stops);
  const out = along([[-60, 0], ...road.slice(1)]);
  const home = along([[-60, 80], [300, 80], [300, 0], [-900, 0]]);
  assert.equal(drive(stops, line, [...out.filter(([x, y]) => Math.hypot(x - 300, y - 40) > 75), ...home]).lasts, "C E F C2 B2 A");
  assert.equal(drive(stops, line, [...out, ...home]).lasts, "C D E F C2 B2 A", "seen at D");
});

test("a side street that both ways take: which one it is shows only after the corner", () => {
  const side: XY[] = [[0, 0], [0, 250], [0, 0]];
  const stops = route({ A: [-900, -6], B: [-450, -6], C: [6, 240], D: [600, -6], C2: [-6, 240], J2: [-80, 6], B2: [-500, 6] });
  const line = roadOf([[-900, 0], ...side, [600, 0], ...side, [-900, 0]], stops);
  const back = along([[0, 60], [0, 250], [0, 0], [450, 0], [0, 0], [0, 250]]);
  assert.equal(drive(stops, line, [...back, ...along([[0, 250], [0, 0], [-900, 0]])]).lasts, "C C2 J2 B2 A", "they turned 150 m before D");
  assert.equal(drive(stops, line, [...back, ...along([[0, 250], [0, 0], [600, 0], ...side, [-900, 0]])]).lasts, "C C2 C D C2 J2 B2 A", "and on to D after all");
});

test("back to a stop of the way home that lies well behind the last one, and then on", () => {
  for (const c2 of [-120, -200, -300]) {
    const stops = straight(600, c2);
    const line = straightRoad(600, stops);
    assert.equal(drive(stops, line, along([[-300, 0], [200, 0], [c2, 0], [600, 0], [-560, 0]])).lasts, "C C2 C D C2 B2", `C2 ${-c2} m behind C`);
    assert.equal(drive(stops, line, along([[-300, 0], [600, 0], [-560, 0]])).lasts, "C D C2 B2");
  }
});

test("one stop for both ways: back for someone just before the other end, they are not on the way out again", () => {
  const stops = route({ A: [-900, 0], B: [-600, 0], C: [-300, 0], D: [0, 0] });
  const line = roadOf([[-900, 0], [0, 0], [-900, 0]], stops);
  const places = along([[-60, 0], [-750, 0], [-100, 0], [-240, 0], [0, 0], [-840, 0]]);
  assert.equal(drive(stops, line, places, after(4)).lasts, "B C D A");
});

test("the way back in a parallel street does not count as being at the last stop", () => {
  const road: XY[] = [[-900, 0], [1000, 0], [1000, 70], [-900, 70], [-900, 0]];
  const stops = route({ A: [-900, 0], B: [-500, 0], C: [0, 0], D: [1000, 0], C2: [250, 70], B2: [-500, 70] });
  const round = along([[0, 0], [600, 0], [600, 70], [250, 70], [250, 0], [1000, 0]]);
  const { lasts, wentOn } = drive(stops, roadOf(road, stops), round, after(3));
  assert.equal(lasts, "C2 C D");
  assert.equal(wentOn[0]!.from!.lastStopAtMs, 0, "when they were at C");
});

test("a late position leaves the open way as it is", () => {
  const stops = straight(600, 0);
  const line = straightRoad(600, stops);
  const { progress } = drive(stops, line, along([[0, 0], [200, 0], [0, 0]]), after(3));
  for (const at of [[130, 0], [590, 0]] as const) {
    const late = advanceProgress({ ...progress, newestAtMs: 200_000 }, R, stops, place(at), 199_000, line);
    assert.deepEqual([late.reachedStopId, late.from, late.progress.openWay], [null, undefined, progress.openWay]);
  }
});

test("a turning place well past the last stop is not the way back", () => {
  // Stops on one side only: from D the road goes 120 m on, round and straight back to A, where they wait five minutes.
  const stops = route({ A: [-600, 0], M: [0, -8], D: [500, -8] });
  const wait = Array.from({ length: 60 }, (): XY => [620, 0]);
  const places = [...along([[-660, 0], [620, 0]]), ...wait, ...along([[620, 0], [-600, 0], [500, 0]])];
  for (const line of [roadOf([[-600, 0], [620, 0], [-600, 0]], stops), roadOf([[-600, 0], [500, 0], [-600, 0]], stops), null]) {
    assert.equal(drive(stops, line, places, after(3)).reached, "A M D A M D");
  }
});

test("whose people they may be near: the next stop's, and on the way back also those of the stops until the way out begins", () => {
  const stops = straight(900, 80);
  const names = (places: XY[], line: ReturnType<typeof loopLine>) => {
    const { progress } = drive(stops, line, places, after(3));
    return nextStopIds(progress.wayBack, legAt(stops, line, 3)).map((id) => stops[id - 1]!.name).join(" ");
  };
  for (const line of [straightRoad(900, stops), null]) {
    assert.equal(names(along([[30, 0], [400, 0]]), line), "D");
    assert.equal(names(along([[30, 0], [400, 0], [250, 0]]), line), "D C2 B2");
    // Turned before anyone could know, or gone back for something: past C2 either way.
    assert.equal(names(along([[30, 0], [-250, 0]]), line), "D B2");
  }
});

test("a late position changes no notes and reaches only the next stop", () => {
  const stops = straight(600, 80);
  const line = straightRoad(600, stops);
  // The vehicle's tracker sends each place 20 s after the phone.
  const phone = outAndBack(600);
  const both = phone.flatMap((at, i): (XY | { at: XY; agoS: number })[] => (i < 4 ? [at] : [at, { at: phone[i - 4]!, agoS: 45 }]));
  assert.equal(drive(stops, line, both, after(2)).reached, "C D C2 B2");

  const onTheWay = advanceProgress(after(3), R, stops, place([300, 0]), 60_000, line).progress;
  const before = { ...onTheWay, newestAtMs: 60_000 };
  const late = advanceProgress(before, R, stops, place([90, 0]), 40_000, line);
  assert.deepEqual([late.reachedStopId, late.progress], [null, before]);
  assert.equal(advanceProgress(before, R, stops, place([590, 0]), 40_000, line).reachedStopId, 4);
  // On the way back, too, an old place near C2 may be from the way there.
  const turned = { ...after(3), newestAtMs: 60_000, wayBack: { turned: true as const } };
  assert.equal(advanceProgress(turned, R, stops, place([80, 0]), 60_000, line).reachedStopId, null);
  assert.equal(advanceProgress(turned, R, stops, place([80, 0]), 60_001, line).reachedStopId, 5);
});

test("the newest time is known also while Full, when no place is kept", () => {
  const stops = straight(600, 80);
  const full = after(3, { wasFull: true, newestAtMs: 60_000, wayBack: { leftM: { least: 300, most: 300 }, nearestM: 300 } });
  assert.deepEqual(advanceProgress(full, R, stops, place([90, 0]), 50_000, straightRoad(600, stops)).progress, full);
});

test("a next stop just behind the last one counts only after they have been at the last one", () => {
  // The turning place D is 120 m after C, and C2 lies between them.
  const stops = straight(120, 50);
  for (const line of [straightRoad(120, stops), null]) {
    const seen: string[] = [];
    let progress = after(3);
    along([[5, 0], [120, 0], [-560, 0]]).forEach(([x, y], i) => {
      const q = advanceProgress(progress, R, stops, place([x, y]), (i + 1) * 5_000, line);
      progress = q.progress;
      if (q.reachedStopId !== null) seen.push(`${stops[q.reachedStopId - 1]!.name} at ${Math.round(x)}`);
    });
    // D counts from 60 m before it, where they are still beside C2; C2 counts after they were nearer to D.
    assert.deepEqual(seen, ["D at 65", "C2 at 55", "B2 at -455"]);
  }
});

test("that stop is not lost when nobody saw them at the last one or at it", () => {
  const stops = straight(120, 50);
  const line = straightRoad(120, stops);
  const atD = drive(stops, line, along([[0, 0], [70, 0]]), after(3)).progress;
  assert.equal(atD.lastStopId, 4);
  assert.equal(drive(stops, line, [[10, 0], [-20, 0]], { ...atD, lastStopAtMs: 0, newestAtMs: 0 }).reached, "C2");
  assert.equal(drive(stops, line, [[-30, 0], [-60, 0]], { ...atD, lastStopAtMs: 0, newestAtMs: 0 }).reached, "C2");
  // Two such positions with one at the last stop between them are no sign.
  const { wayBack } = drive(stops, line, [[-30, 0], [80, 0]], { ...atD, lastStopAtMs: 0, newestAtMs: 0, wayBack: undefined }).progress;
  assert.equal(wayBack?.away, undefined);
});

test("progress stored by the version before, or with other notes, goes on", () => {
  const stops = straight(600, 20);
  const line = straightRoad(600, stops);
  const stored = { ...after(3), seen: { ...place([150, 0]), atMs: 4_000 } };
  for (const from of [stored, { ...stored, away: true, nearestNextM: 340 } as EtrikeProgress]) {
    assert.equal(drive(stops, line, along([[180, 0], [600, 0], [-560, 0]]), from).reached, "D C2 B2");
    assert.equal(drive(stops, line, along([[180, 0], [0, 0], [-560, 0]]), from).reached, "C2 B2");
  }
});
