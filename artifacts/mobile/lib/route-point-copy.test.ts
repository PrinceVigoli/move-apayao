import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { offeredPoints, pickerView, spotLabel, type PickerInput } from "./route-point-copy";
import { MIN_RIDE_M, pointAlong, type LatLon, type RouteLine } from "./route-point";

// Metres east and north of a corner near Pudtol.
const ORIGIN = { lat: 18.2, lon: 121.37 };
const M_LAT = (Math.PI / 180) * 6_371_000;
const M_LON = M_LAT * Math.cos((ORIGIN.lat * Math.PI) / 180);
const at = (east: number, north: number): LatLon => ({
  lat: ORIGIN.lat + north / M_LAT,
  lon: ORIGIN.lon + east / M_LON,
});

function road(points: [number, number][], measures: number[], options: { closed?: boolean; unpinned?: number[] } = {}): RouteLine {
  let lengthM = 0;
  for (let i = 1; i < points.length; i++) {
    lengthM += Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]);
  }
  return {
    coords: points.map(([e, n]) => at(e, n)),
    closed: options.closed ?? false,
    lengthM,
    stops: measures.map((alongM, i) => ({ id: `s${i + 1}`, alongM, pinned: !options.unpinned?.includes(i + 1) })),
  };
}

/** 6 km straight east; stops 1 to 6 every kilometre from 500 m on, the last at 5.5 km. */
const MEASURES = [500, 1500, 2500, 3500, 4500, 5500];
const straight = road([[0, 0], [6000, 0]], MEASURES);
/** An e-trike loop that goes out and comes back over the same road. */
const outAndBack = road([[0, 0], [2000, 0], [2000, 5], [0, 5]], [0, 1000, 2000, 3000], { closed: true });

const input = (over: Partial<PickerInput>): PickerInput => ({
  service: "ejeep",
  purpose: "on",
  line: straight,
  place: null,
  finding: false,
  way: null,
  ...over,
});
const tap = (east: number, north: number) => ({ ...at(east, north), source: "tap" as const, accuracyM: null });
const gps = (east: number, north: number, accuracyM: number | null = 8) => ({ ...at(east, north), source: "gps" as const, accuracyM });
const near = (actual: number, expected: number, by = 3) =>
  assert.ok(Math.abs(actual - expected) <= by, `${actual} is not about ${expected}`);

describe("getting on", () => {
  it("on the route: names the stops around the spot and goes to the next step", () => {
    const view = pickerView(input({ place: gps(2900, 30) }));
    assert.equal(view.heading, "Where will you get on?");
    assert.deepEqual(view.choice, { title: "Pick me up here", detail: "On the route, between stops 3 and 4" });
    assert.equal(view.button, "Next: where to get off");
    assert.equal(view.notice, null);
    assert.equal(view.text, null);
    near(view.point!.alongM, 2900);
    near(view.point!.lat, straight.coords[0]!.lat, 0.00002);
  });

  it("an e-trike has no next step, so the button says what happens", () => {
    assert.equal(pickerView(input({ service: "etrike", place: gps(2900, 30) })).button, "Pick me up here");
  });

  it("an e-jeep that drives a side road in and out: the first time counts, as on the server", () => {
    const spur = road([[0, 0], [2000, 0], [2000, 1000], [1992, 1000], [1992, 0], [5000, 0]], [0, 1000, 3000, 7000]);
    // Nearer to the way back (3500 m) than to the way in (2500 m).
    const view = pickerView(input({ line: spur, place: tap(1990, 500) }));
    near(view.point!.alongM, 2500);
    assert.equal(view.choice?.detail, "On the route, between stops 2 and 3");
    // Getting off after 3000 m: only the way back is left.
    near(pickerView(input({ purpose: "off", minAlongM: 3000, line: spur, place: tap(2000, 500) })).point!.alongM, 3500, 10);
  });

  it("numbers stops only between two stops with pins", () => {
    const detail = (unpinned: number[]) =>
      pickerView(input({ line: road([[0, 0], [6000, 0]], MEASURES, { unpinned }), place: gps(2900, 30) })).choice?.detail;
    assert.equal(detail([3]), "On the route");
    assert.equal(detail([4]), "On the route");
    assert.equal(detail([3, 4]), "On the route");
    assert.equal(detail([2, 5]), "On the route, between stops 3 and 4");
  });

  it("on a loop the first stop follows the last one", () => {
    const loop = road([[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]], [0, 1000, 2000], { closed: true });
    const view = pickerView(input({ service: "etrike", line: loop, place: tap(20, 500) }));
    assert.equal(view.choice?.detail, "On the route, between stops 3 and 1");
  });

  it("a walk away: how far, and to the green dot", () => {
    const view = pickerView(input({ place: gps(2900, 269) }));
    assert.equal(view.heading, "Walk 350 m to the route");
    assert.equal(
      view.text,
      "The e-jeep doesn't pass where you are. Wait at the green dot and it will pick you up there.",
    );
    assert.equal(view.button, "Pick me up at the green dot");
    assert.equal(view.choice, null);
    // What is sent is the green dot, not where the person stands.
    near(view.point!.lat, straight.coords[0]!.lat, 0.00002);
    assert.match(pickerView(input({ service: "etrike", place: gps(2900, 269) })).text!, /^The e-trike doesn't pass/);
    // A tapped place is not "where you are".
    assert.equal(
      pickerView(input({ place: tap(2900, 269) })).text,
      "The e-jeep doesn't pass there. Wait at the green dot and it will pick you up there.",
    );
  });

  it("far away: no main button until they tap", () => {
    const view = pickerView(input({ place: gps(2900, 4000) }));
    assert.equal(view.heading, "You are 5.2 km from this route");
    assert.equal(view.text, "Tap a spot on the route, or choose a stop.");
    assert.equal(view.button, null);
    assert.equal(view.point, null);
    // Also when the nearest place is past the last stop.
    assert.equal(pickerView(input({ place: gps(6000, 4000) })).button, null);
    assert.match(pickerView(input({ place: gps(6000, 4000) })).heading, /^You are/);
    assert.equal(pickerView(input({ place: tap(2900, 20) })).button, "Next: where to get off");
    assert.equal(pickerView(input({ place: tap(2900, 4000) })).button, "Pick me up at the green dot");
  });

  it("no location: asks for a tap", () => {
    const view = pickerView(input({}));
    assert.equal(view.heading, "Where will you get on?");
    assert.equal(view.text, "Tap the map where you will wait.");
    assert.equal(view.button, null);
    assert.match(pickerView(input({ finding: true })).text!, /^Finding your location/);
  });

  it("a fix worse than 50 m, or of unknown quality, must be checked", () => {
    const words = "Your location is not exact. Check the dot, or tap the right spot.";
    assert.equal(pickerView(input({ place: gps(2900, 30, 51) })).notice, words);
    assert.equal(pickerView(input({ place: gps(2900, 30, null) })).notice, words);
    assert.equal(pickerView(input({ place: gps(2900, 269, 80) })).notice, words);
    assert.equal(pickerView(input({ place: gps(2900, 30, 50) })).notice, null);
    assert.equal(pickerView(input({ place: tap(2900, 30) })).notice, null);
  });

  it("before the first stop it is the first stop; from the last stop on nobody gets on", () => {
    const early = pickerView(input({ place: tap(100, 0) }));
    near(early.point!.alongM, 500, 1);
    near(early.point!.distanceM, 400);
    assert.equal(early.point!.afterStop, 0);
    assert.equal(early.heading, "Walk 500 m to the route");
    for (const east of [5470, 5500, 5900]) {
      const late = pickerView(input({ place: tap(east, 10) }));
      assert.equal(late.point, null, String(east));
      assert.equal(late.button, null);
      assert.equal(late.text, "The trip ends there. Tap a spot before the last stop.");
    }
    assert.ok(pickerView(input({ place: tap(5400, 10) })).point);
  });
});

describe("getting off", () => {
  const off = (over: Partial<PickerInput>) => pickerView(input({ purpose: "off", minAlongM: 2900, ...over }));

  it("says where, with its own button", () => {
    const view = off({ place: tap(4900, 20) });
    assert.equal(view.heading, "Where will you get off?");
    assert.deepEqual(view.choice, { title: "Drop me off here", detail: "On the route, between stops 5 and 6" });
    assert.equal(view.button, "Drop me off here");
    assert.equal(off({}).text, "Tap the map where you will get off.");
  });

  it("never at or before the place where they get on, nor within 50 m after it", () => {
    for (const east of [1000, 2900, 2940]) {
      const view = off({ place: tap(east, 10) });
      assert.equal(view.point, null, String(east));
      assert.equal(view.button, null);
      assert.equal(view.text, "Tap a spot after the place where you get on.");
    }
    near(off({ place: tap(2900 + MIN_RIDE_M + 5, 10) }).point!.alongM, 2955);
  });

  it("past the last stop it is the last stop", () => {
    const view = off({ place: tap(5560, 0) });
    near(view.point!.alongM, 5500, 1);
    assert.equal(view.choice?.detail, "On the route, at the last stop");
    assert.equal(view.button, "Drop me off here");
  });

  it("beside the road: get off at the dark square and walk", () => {
    const view = off({ place: tap(4000, 269) });
    assert.equal(view.heading, "Walk 350 m from the route");
    assert.equal(view.text, "The e-jeep doesn't pass there. Get off at the dark square and walk from there.");
    assert.equal(view.button, "Drop me off at the dark square");
  });

  it("on a road driven twice it takes the pass after getting on", () => {
    // East 3 km, then back west over the same road.
    const twice = road([[0, 0], [3000, 0], [3000, 5], [0, 5]], [0, 1500, 3000, 4500, 6000]);
    const view = off({ line: twice, minAlongM: 2000, place: tap(1000, 0) });
    near(view.point!.alongM, 5005, 10);
  });
});

describe("two directions", () => {
  // As the server makes them: the end after each stop. Stops 1 and 3 are the ends.
  const labels = ["towards Market", "towards Market", "towards Plaza", "towards Plaza"];
  const ask = (over: Partial<PickerInput>) =>
    pickerView(input({ service: "etrike", line: outAndBack, place: tap(500, 0), directionLabels: labels, ...over }));

  it("an e-trike passenger says which way; the answer gives the point", () => {
    const view = ask({});
    assert.equal(view.question, "Which way are you going?");
    // Between stop 4 and stop 1 it drives to Plaza, although Plaza's own label says Market.
    assert.deepEqual(view.ways.map((way) => [way.afterStop, way.label]).sort(), [[0, "Towards Market"], [3, "Towards Plaza"]]);
    assert.equal(view.button, null);
    const back = view.ways.find((way) => way.label === "Towards Plaza");
    const chosen = ask({ way: back!.afterStop });
    assert.equal(chosen.button, "Pick me up here");
    assert.equal(chosen.ways.length, 2);
    near(chosen.point!.alongM, 3505, 10);
  });

  it("without labels it names the next stop", () => {
    const view = ask({ directionLabels: undefined, stopNames: ["Plaza", "School", "Market", "Church"] });
    assert.deepEqual(view.ways.map((way) => way.label).sort(), ["Towards Plaza", "Towards School"]);
  });

  it("an e-jeep's direction is already chosen: the nearest pass, no question", () => {
    const view = pickerView(input({ line: { ...outAndBack, closed: false }, place: tap(500, 0) }));
    assert.equal(view.question, null);
    assert.ok(view.point);
  });
});

it("a spot is named by the stops with pins around it, as on the ticket", () => {
  const names = ["Payanan", "Gym", "Luna NHS", "Market", "Chapel", "ASC"];
  const label = (unpinned: number[], east: number) => {
    const line = road([[0, 0], [6000, 0]], MEASURES, { unpinned });
    return spotLabel(line, names, offeredPoints({ line, purpose: "on" }, at(east, 0)).points[0]!.afterStop);
  };
  assert.equal(label([], 2900), "between Luna NHS and Market");
  assert.equal(label([4], 2900), "between Luna NHS and Chapel");
  assert.equal(label([1, 2, 3], 2900), "before Market");
  assert.equal(label([4, 5, 6], 2900), "after Luna NHS");
  assert.equal(label([1, 2, 3, 4, 5, 6], 2900), "on the route");
});

it("a place along the line", () => {
  const point = pointAlong(straight, 1500, at(1500, 40));
  near(point.distanceM, 40);
  assert.equal(point.afterStop, 1);
  near(point.lon, at(1500, 0).lon, 0.00002);
});

describe("the picker screen", () => {
  // Source checks: it needs React Native, which node cannot load.
  const source = readFileSync(new URL("../components/RoutePointPicker.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");

  it("draws on the shared map, in the colour of the ride, with a recenter button", () => {
    const map = source.match(/<AppMap[\s\S]*?\n\s*\/>/)?.[0] ?? "";
    assert.match(map, /onPressMap=/);
    // Without a position the button asks for location instead of doing nothing.
    assert.match(map, /onRecenter=\{showMe\}/);
    assert.match(
      source,
      /const showMe = \(\) => \{\s*setAskedForMe\(\{ at: Date\.now\(\), known: !!user \}\);\s*if \(!user\) void turnOnLocation\(location\)\.catch\(/,
    );
    assert.match(map, /bottom: sheetHeight/);
    assert.match(source, /kind: service, arrows: true/);
    assert.match(source, /kind: "walk"/);
    // A tap on a stop pin is a tap on that place, not a dead tap.
    assert.match(map, /onPressStop=/);
  });

  it("what the map shows comes from lib/picker-focus.ts", () => {
    assert.match(source, /focus=\{focus\}/);
    const focus = source.match(/const focus = useMemo\([\s\S]*?\n {2}\);\n/)?.[0] ?? "";
    assert.match(focus, /pickerFocus\(\{/);
    assert.match(focus, /place: place && latLng\(place\),\s*dot: point && latLng\(point\),\s*tap: tapped && tapped\.tap,/);
    assert.match(focus, /walk: beside && view\.choice === null,\s*question: view\.question !== null,\s*way,/);
    // Everything that goes in is watched.
    assert.match(focus, /\[askedForMe, user, lineCoords, place, point, tapped, beside, view\.choice, view\.question, way\]/);
  });

  it("what they do last counts: a place they asked for before does not come back", () => {
    assert.match(source, /onTouch=\{\(\) => \{\s*if \(!user\) setAskedForMe\(null\);\s*\}\}/);
    // The answer to "Which way are you going?" shows the spot they get.
    assert.match(source, /const answer = \(afterStop: number\) => \{\s*setAskedForMe\(null\);\s*setWay\(afterStop\);\s*\};/);
    assert.match(source, /onPress=\{\(\) => answer\(option\.afterStop\)\}/);
    // A tap on the map or on a stop, also when the person is on the map already: that place is shown.
    assert.match(source, /const moveTo = \(\{ latitude, longitude \}: LatLng\) => \{[^}]*setAskedForMe\(null\);/);
  });

  it("keeps the dot or the square it will send in view, and no other pin", () => {
    // Where they get on may rightly be far away while they choose where to get off.
    assert.match(source, /\{ id: "board", \.\.\.latLng\(point\), title: "Get on here", keepInView: true \}/);
    assert.match(source, /\{ id: "alight", \.\.\.latLng\(point\), title: "Get off here", keepInView: true \}/);
    assert.equal(source.match(/keepInView/g)?.length, 2);
  });

  it("always offers a stop, and telling the driver only for getting off", () => {
    assert.match(source, /title="Choose a stop instead"/);
    assert.match(source, /purpose === "off" && onTellDriver &&/);
    assert.match(source, /I'll tell the driver/);
    assert.match(source, /Your place is kept until the last stop\./);
  });

  it("sends the point on the line, once", () => {
    assert.match(source, /onPoint\(view\.point, isFallback \? null : \{ lat, lon \}\)/);
    assert.match(source, /if \(!view\.point \|\| sent\.current\) return;/);
  });

  it("the second tap of a double tap does nothing on the map that just opened", () => {
    assert.match(source, /const early = \(\) => performance\.now\(\) - openedAt\.current < TAP_GUARD_MS;/);
    assert.match(source, /const send = \(\) => \{\s*if \(early\(\)\) return;/);
    assert.match(source, /onPress=\{\(\) => !early\(\) && onTellDriver\(\)\}/);
    assert.match(source, /if \(!early\(\)\) onChooseStop\(/);
    assert.match(source, /title="Choose a stop instead" onPress=\{chooseStop\}/);
    assert.equal(source.match(/\bonChooseStop\(/g)?.length, 2, "in the props and in chooseStop only");
  });

  it("no pin for getting on at a stop whose place is a guess", () => {
    assert.match(source, /purpose === "off" && showGetOn && minAlongM !== undefined/);
  });

  it("the phone's back button closes it, and nothing hides under the navigation bar", () => {
    assert.match(source, /BackHandler\.addEventListener\("hardwareBackPress"/);
    assert.match(source, /insets\.bottom/);
    assert.doesNotMatch(source, /draggable/);
  });
});
