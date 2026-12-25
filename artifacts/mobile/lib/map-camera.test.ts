import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CAMERA_CHECK_MS, CAMERA_SETTLE_MS, CAMERA_TRIES, createMapCamera, isFramed, isUncovered } from "./map-camera";
import { cameraMove, moveCorners } from "./map-focus";

const MOVE_MS = 500;

/**
 * Android's map: a change of the padding stops a move that is under way. It
 * shows a place only when a move to it has ended.
 */
function androidMap({ opened = true } = {}) {
  let now = 0;
  let timer: { at: number; run: () => void } | null = null;
  let moving: { to: string; ends: number } | null = null;
  const map = { shows: "pickup", moves: [] as string[], glides: [] as boolean[], tells: true, asked: 0, covered: false };
  const arrive = () => {
    if (moving && now >= moving.ends) {
      map.shows = moving.to;
      moving = null;
    }
  };
  const camera = createMapCamera<string>({
    move: (to, glide) => {
      map.moves.push(to);
      map.glides.push(glide);
      const ms = glide ? MOVE_MS : 0;
      moving = { to, ends: now + ms };
      arrive();
      return ms;
    },
    framed: async (to, ifCovered) => {
      map.asked += 1;
      if (!map.tells) throw new Error("no map");
      return map.shows === to || (ifCovered && !map.covered);
    },
    setTimer: (run, ms) => (timer = { at: now + ms, run }),
    clearTimer: () => (timer = null),
  });
  /** Lets the time go by, a hundredth of a second at a time. */
  const run = async (ms: number) => {
    for (const end = now + ms; now < end; ) {
      now += 10;
      arrive();
      if (timer && now >= timer.at) {
        const due = timer;
        timer = null;
        due.run();
      }
      await answers();
    }
  };
  if (opened) {
    // It showed a first place before.
    camera.show("pickup");
    camera.stop();
    camera.show("pickup");
  }
  const ready = opened ? run(1_000).then(() => Object.assign(map, { moves: [], glides: [], asked: 0 })) : Promise.resolve();
  return {
    map,
    camera,
    ready,
    /** The new padding of the sheet lands on the map. */
    padding: () => (moving = null),
    /** Something puts the map back to where it opened, far out. */
    reset: () => {
      moving = null;
      map.shows = "far out";
    },
    run,
  };
}
/** Lets what the map was asked be answered. */
const answers = () => new Promise((resolve) => setImmediate(resolve));
const LONG = 10_000;

test("a destination is chosen and the sheet grows with it: one move, and it gets there", async () => {
  const { map, camera, padding, run, ready } = androidMap();

  await ready;
  camera.show("trip");
  await run(20);
  // The sheet was measured: framed again, and the padding lands after the command.
  camera.show("trip");
  padding();
  await run(LONG);
  assert.equal(map.shows, "trip");
  assert.deepEqual(map.moves, ["trip"]);
});

test("a sheet that goes through many sizes: the map waits for the last one", async () => {
  const { map, camera, padding, run, ready } = androidMap();

  await ready;
  for (let i = 0; i < 12; i++) {
    camera.show("trip");
    await run(30);
    padding();
  }
  assert.deepEqual(map.moves, []);
  await run(LONG);
  assert.equal(map.shows, "trip");
  assert.deepEqual(map.moves, ["trip"]);
});

test("a padding that lands late stops the move: it is made again", async () => {
  const { map, camera, padding, run, ready } = androidMap();

  await ready;
  camera.show("trip");
  await run(CAMERA_SETTLE_MS + 200);
  padding();
  await run(LONG);
  assert.equal(map.shows, "trip");
  assert.deepEqual(map.moves, ["trip", "trip"]);
});

test("nothing was stopped: the map moves once and is asked once", async () => {
  const { map, camera, run, ready } = androidMap();

  await ready;
  camera.show("trip");
  await run(LONG);
  assert.deepEqual(map.moves, ["trip"]);
  assert.equal(map.asked, 1);
});

test("the person's finger wins, at every moment", async () => {
  for (const at of [0, CAMERA_SETTLE_MS + 100, CAMERA_SETTLE_MS + MOVE_MS + CAMERA_CHECK_MS - 20]) {
    const { map, camera, padding, run, ready } = androidMap();

    await ready;
    camera.show("trip");
    await run(at);
    padding();
    const before = map.moves.length;
    camera.stop();
    await run(LONG);
    assert.equal(map.moves.length, before, `after ${at} ms`);
  }
});

test("a finger while the map is still being asked counts too", async () => {
  let answer: (framed: boolean) => void = () => undefined;
  const moves: string[] = [];
  let due: (() => void) | null = null;
  const camera = createMapCamera<string>({
    move: (to) => (moves.push(to), 0),
    framed: () => new Promise((resolve) => (answer = resolve)),
    setTimer: (run) => (due = run),
    clearTimer: () => (due = null),
  });
  const tick = () => (due as (() => void) | null)?.();
  camera.show("trip");
  tick();
  tick();
  camera.stop();
  answer(false);
  await answers();
  tick();
  assert.deepEqual(moves, ["trip"]);
});

test("the last place wins, and it never goes on for ever", async () => {
  const { map, camera, padding, run, ready } = androidMap();

  await ready;
  camera.show("trip");
  await run(CAMERA_SETTLE_MS + 200);
  camera.show("vehicle");
  padding();
  await run(LONG);
  assert.equal(map.shows, "vehicle");
  assert.equal(map.moves.filter((to) => to === "trip").length, 1);

  const never = androidMap();


  await never.ready;
  never.camera.show("trip");
  for (let i = 0; i < 100; i++) {
    await never.run(100);
    never.padding();
  }
  assert.equal(never.map.moves.length, 1 + CAMERA_TRIES);
});

test("a map that cannot tell is left alone", async () => {
  const { map, camera, run, ready } = androidMap();

  await ready;
  map.tells = false;
  camera.show("trip");
  await run(LONG);
  assert.deepEqual(map.moves, ["trip"]);
});

test("a map that opens: the first place is there at once, without a flight; the next one glides", async () => {
  const { map, camera, run } = androidMap({ opened: false });
  camera.show("trip");
  await run(CAMERA_SETTLE_MS);
  assert.equal(map.shows, "trip");
  await run(LONG);
  assert.deepEqual(map.glides, [false]);
  camera.show("vehicle");
  await run(LONG);
  assert.equal(map.shows, "vehicle");
  assert.deepEqual(map.glides, [false, true]);
});

test("a map that starts slowly is put back to far out: it is set again, also after two seconds", async () => {
  const { map, camera, reset, run } = androidMap({ opened: false });
  camera.show("trip");
  for (let i = 0; i < 20; i++) {
    await run(100);
    reset();
  }
  await run(LONG);
  assert.equal(map.shows, "trip");
  assert.ok(map.glides.every((glide) => !glide));
});

test("the person moved the map while it opened: the next place glides", async () => {
  const { map, camera, run } = androidMap({ opened: false });
  camera.show("trip");
  await run(CAMERA_SETTLE_MS + 50);
  camera.stop();
  camera.show("vehicle");
  await run(LONG);
  assert.deepEqual(map.glides, [false, true]);
});

test("a tapped place moves the map only when the sheet that grew covers it", async () => {
  for (const covered of [true, false]) {
    const { map, camera, run, ready } = androidMap();
    await ready;
    map.covered = covered;
    // The sheet goes through a few sizes: the map is asked when it has the last one.
    for (let i = 0; i < 5; i++) {
      camera.show("spot", true);
      await run(30);
    }
    assert.equal(map.asked, 0);
    await run(LONG);
    assert.deepEqual(map.moves, covered ? ["spot"] : []);
    assert.equal(map.shows, covered ? "spot" : "pickup");
  }
});

test("a tap while the map still goes to a place: it gets there first, also when it starts slowly, then it looks at the tapped one", async () => {
  for (const at of [0, CAMERA_SETTLE_MS - 10, CAMERA_SETTLE_MS + 50, CAMERA_SETTLE_MS + CAMERA_CHECK_MS - 20]) {
    for (const covered of [true, false]) {
      const { map, camera, reset, run } = androidMap({ opened: false });
      map.covered = covered;
      camera.show("routes");
      await run(at);
      camera.show("spot", true);
      reset();
      await run(LONG);
      assert.equal(map.shows, covered ? "spot" : "routes", `tapped after ${at} ms`);
      assert.ok(map.moves.includes("routes"));
    }
  }
  // The finger that moves the map ends both.
  const { map, camera, run } = androidMap({ opened: false });
  map.covered = true;
  camera.show("routes");
  camera.show("spot", true);
  camera.stop();
  await run(LONG);
  assert.deepEqual(map.moves, []);
  // After that a tap is looked at as always.
  camera.show("spot", true);
  await run(LONG);
  assert.deepEqual(map.moves, ["spot"]);
});

test("a tapped place whose card is closed is forgotten, and the map still gets to where it was going", async () => {
  for (const at of [0, CAMERA_SETTLE_MS - 10, CAMERA_SETTLE_MS + 50, CAMERA_SETTLE_MS + CAMERA_CHECK_MS - 20]) {
    const { map, camera, reset, run } = androidMap({ opened: false });
    map.covered = true;
    camera.show("person");
    await run(at);
    camera.show("spot", true);
    reset();
    await run(20);
    camera.forget();
    await run(LONG);
    assert.equal(map.shows, "person", `tapped after ${at} ms`);
    assert.ok(!map.moves.includes("spot"));
  }
  // Nothing under way: the look at it that was still to come is dropped too.
  const { map, camera, run, ready } = androidMap();
  await ready;
  map.covered = true;
  camera.show("spot", true);
  await run(CAMERA_SETTLE_MS - 10);
  camera.forget();
  await run(LONG);
  assert.deepEqual(map.moves, []);
  // The next tap is looked at as always.
  camera.show("spot", true);
  await run(LONG);
  assert.deepEqual(map.moves, ["spot"]);
});

test("a tapped place that is covered: the person's finger wins, and a map that cannot tell stays", async () => {
  for (const at of [0, CAMERA_SETTLE_MS - 10, CAMERA_SETTLE_MS + 100]) {
    const { map, camera, padding, run, ready } = androidMap();
    await ready;
    map.covered = true;
    camera.show("spot", true);
    await run(at);
    padding();
    const before = map.moves.length;
    camera.stop();
    await run(LONG);
    assert.equal(map.moves.length, before, `after ${at} ms`);
  }

  const { map, camera, run, ready } = androidMap();
  await ready;
  Object.assign(map, { covered: true, tells: false });
  camera.show("spot", true);
  await run(LONG);
  assert.deepEqual(map.moves, []);
});

test("isUncovered: a place can be seen with its whole pin, above the sheet and below the top bar", () => {
  const size = { width: 360, height: 700 };
  const covered = { top: 100, right: 0, bottom: 350, left: 0 };
  assert.equal(isUncovered({ x: 180, y: 225 }, size, covered), true);
  assert.equal(isUncovered({ x: 5, y: 330 }, size, covered), true, "beside the edge of the phone nothing covers it");
  assert.equal(isUncovered({ x: 180, y: 345 }, size, covered), false, "half of the pin is behind the sheet");
  assert.equal(isUncovered({ x: 180, y: 420 }, size, covered), false, "behind the sheet");
  assert.equal(isUncovered({ x: 180, y: 105 }, size, covered), false, "half of the pin is behind the top bar");
  assert.equal(isUncovered({ x: 180, y: 60 }, size, covered), false, "behind the top bar");
  assert.equal(isUncovered({ x: -40, y: 225 }, size, covered), false, "beside the screen: the road left of a tapped house");
  assert.equal(isUncovered({ x: 400, y: 225 }, size, covered), false, "beside the screen: the road right of it");
});

test("isFramed: the asked corners fill the part that the bars and the sheet leave free", () => {
  const size = { width: 360, height: 700 };
  // A top bar, half a page of sheet, and 32 on every side.
  const covered = { top: 100 + 32, right: 32, bottom: 350 + 32, left: 32 };
  // Free: 296 wide, 186 high, its middle at 180, 225.
  assert.equal(isFramed([{ x: 100, y: 318 }, { x: 260, y: 132 }], size, covered), true);
  assert.equal(isFramed([{ x: 32, y: 260 }, { x: 328, y: 190 }], size, covered), true, "a wide trip");
  // Street zoom at the pickup: the destination is far outside.
  assert.equal(isFramed([{ x: 180, y: 225 }, { x: 2400, y: -3100 }], size, covered), false);
  // Framed for the whole map: the pickup lies behind the sheet.
  assert.equal(isFramed([{ x: 60, y: 560 }, { x: 300, y: 140 }], size, covered), false);
  assert.equal(isFramed([{ x: 100, y: 443 }, { x: 260, y: 257 }], size, covered), false, "right size, too low");
  // One place: it has no size, only its middle counts.
  assert.equal(isFramed([{ x: 180, y: 225 }, { x: 180, y: 225 }], size, covered), true);
  assert.equal(isFramed([{ x: 180, y: 350 }, { x: 180, y: 350 }], size, covered), false, "behind the card");
  // Much too far out.
  assert.equal(isFramed([{ x: 170, y: 235 }, { x: 190, y: 215 }], size, covered), false);
});

test("a tapped pin comes to the middle of the free part, at the zoom the person chose", () => {
  const point = { latitude: 18.02, longitude: 121.18 };
  const free = { top: 100, right: 0, bottom: 350, left: 0 };
  const move = cameraMove({ type: "pan", point }, { width: 360, height: 700 }, free);
  assert.deepEqual(move, { type: "pan", point });
  assert.deepEqual(moveCorners(move!), [point, point]);

  const read = (path: string) => readFileSync(join(import.meta.dirname, path), "utf8").replace(/\r\n/g, "\n");
  assert.match(read("../hooks/useMapCamera.ts"), /animateCamera\(\{ center: move\.point \}, \{ duration: ms \}\)/);
  const map = read("../components/map/AppMap.tsx");
  assert.match(map, /markTouched\(\);\s*const pin = vehicles\.find\(/);
  // The card opens after the tap, and may grow: the pin moves along.
  assert.match(
    map,
    /else if \(tapped\.current && tapped\.current\.shownFor !== shownFor\) \{\s*showTapped\(tapped\.current\.point, tapped\.current\.ifCovered\);\s*\}/,
  );
  assert.match(map, /const markTouched = \(\) => \{[^}]*\};\s*tapped\.current = null;/);
  // The booking page's driver card stands on the sheet: both cover the map.
  const booking = read("../components/OnDemandBookingScreen.tsx");
  assert.match(
    booking,
    /<View pointerEvents="box-none" onLayout=\{\(e\) => setSheetHeight\(e\.nativeEvent\.layout\.height\)\}>\s*\{popupDriver && \(/,
  );
  assert.equal(booking.match(/setSheetHeight\(/g)!.length, 1);
});

test("a tapped stop or terminal comes to the middle too, so nothing covers its name, and the same tap still chooses it", () => {
  const map = readFileSync(join(import.meta.dirname, "../components/map/AppMap.tsx"), "utf8").replace(/\r\n/g, "\n");
  assert.match(map, /const pressPin = \(\{ latitude, longitude \}: LatLng\) => \{\s*markTouched\(\);\s*showTapped\(\{ latitude, longitude \}\);\s*\};/);
  const pins = [...map.matchAll(/<PinMarker\b[\s\S]*?\n\s*>/g)].map(([pin]) => pin);
  assert.match(pins.find((pin) => pin.includes("key={`terminal-"))!, /onPress=\{\(\) => pressPin\(pin\)\}/);
  assert.match(
    pins.find((pin) => pin.includes("key={`stop-"))!,
    /onPress=\{\(\) => \{\s*pressPin\(pin\);\s*onPressStop\?\.\(String\(pin\.id\)\);\s*\}\}/,
  );
});

test("a tapped place on the map stays where it is, until the sheet that grows with it covers it", () => {
  const read = (path: string) => readFileSync(join(import.meta.dirname, path), "utf8").replace(/\r\n/g, "\n");
  const map = read("../components/map/AppMap.tsx");
  // The tap itself moves nothing: it is only remembered. The map looks at it
  // after the tap, also when the page chose the same dot again, and again with
  // every new size of the sheet. Nor does the first position of the phone take
  // the map away from it (Home).
  assert.match(
    map,
    /if \(opened\.current && !again\) focusMemory\.current = \{ \.\.\.focusMemory\.current, touched: true \};\s*(?:\/\/.*\s*)*tapped\.current = \{ point, ifCovered: true, shownFor: "" \};\s*onPressMap\?\.\(point, name\);\s*\};/,
  );
  // The same place tapped twice (the name of a shop) is not a map that was moved: the trip to it is still framed when its road comes.
  assert.match(
    map,
    /const pressMap = \(point: LatLng, name\?: string\) => \{\s*(?:\/\/.*\s*)*const again = points\.some\(\(pin\) => pin\.latitude === point\.latitude && pin\.longitude === point\.longitude\);/,
  );
  assert.match(map, /: \{ type: "pan", point \},\s*ifCovered,\s*\);/);
  // A tap that only closed a card (Home), or a place whose card was closed: there is no pin to keep in view.
  assert.match(
    map,
    /const closed = tapped\.current\?\.ifCovered && points\.length === 0;\s*if \(closed\) camera\.forget\(\);\s*if \(plan\.run \|\| plan\.look \|\| closed\) tapped\.current = null;/,
  );
  assert.match(map, /if \(e\.nativeEvent\.action !== "marker-press"\) pressMap\(e\.nativeEvent\.coordinate\);/);
  assert.match(map, /onPoiClick=\{\s*onPressMap\s*\? \(e\) => pressMap\(/);
  // Behind the credit or the round button it cannot be seen either. In the middle it is always good.
  assert.match(
    read("../hooks/useMapCamera.ts"),
    /const clear = \{ \.\.\.covered, bottom: covered\.bottom \+ now\.foot \};\s*return \(\s*isFramed\(corners, now\.size, covered\) \|\|\s*\(ifCovered && \[corners\[0\], \.\.\.also\]\.every\(\(place\) => isUncovered\(place, now\.size, clear\)\)\)\s*\);/,
  );
});

test("the place the page chose for a tap must be seen too: a dot behind the grown sheet comes to the middle", () => {
  // At zoom 17 a house 75 dp above the sheet, its dot on the road 44 dp lower. The sheet grows by 100, so the map shifts up by 50.
  const size = { width: 360, height: 700 };
  const covered = { top: 100, right: 0, bottom: 350, left: 0 };
  const house = { x: 180, y: 700 - 250 - 75 - 50 };
  const dot = { x: 180, y: house.y + 44 };
  assert.deepEqual([house, dot].map((place) => isUncovered(place, size, covered)), [true, false]);
  // The map asks for both, and the dot is the one that goes to the middle: it is where they get on or off.
  const [tapped, chosen] = [{ latitude: 18.02, longitude: 121.18 }, { latitude: 18.0195, longitude: 121.18 }];
  assert.deepEqual(cameraMove({ type: "pan", point: chosen, also: tapped }, size, covered), { type: "pan", point: chosen });

  const read = (path: string) => readFileSync(join(import.meta.dirname, path), "utf8").replace(/\r\n/g, "\n");
  assert.match(
    read("../hooks/useMapCamera.ts"),
    /const also = focus\.type === "pan" && focus\.also \? \[await view\.pointForCoordinate\(focus\.also\)\] : \[\];/,
  );
  const map = read("../components/map/AppMap.tsx");
  assert.match(map, /const chosen = points\.find\(\(pin\) => pin\.keepInView\);/);
  // Another tap may choose a hidden place under the same sheet.
  assert.match(map, /const shownFor = `\$\{insetsKey\(insets\)\}\|\$\{chosen\?\.latitude\},\$\{chosen\?\.longitude\}`;/);
  assert.match(
    map,
    /ifCovered && chosen\s*\? \{ type: "pan", point: \{ latitude: chosen\.latitude, longitude: chosen\.longitude \}, also: point \}\s*: \{ type: "pan", point \},/,
  );
});

test("wiring: a line is framed above what really stands on the sheet", () => {
  const read = (path: string) => readFileSync(join(import.meta.dirname, path), "utf8").replace(/\r\n/g, "\n");
  const map = read("../components/map/AppMap.tsx");
  assert.match(
    map,
    /const foot = onRecenter \? RECENTER\.bottom \+ RECENTER\.size : showCredit \? CREDIT\.bottom \+ CREDIT\.height : 0;\s*const camera = useMapCamera\(mapRef, size, insets, foot\);/,
  );
  assert.match(map, /left: insets\.left \+ 8, bottom: insets\.bottom \+ CREDIT\.bottom/);
  assert.match(map, /right: insets\.right \+ 16, bottom: insets\.bottom \+ RECENTER\.bottom/);
  assert.match(map, /recenter: \{\s*position: "absolute",\s*width: RECENTER\.size,\s*height: RECENTER\.size,/);
  assert.match(read("../hooks/useMapCamera.ts"), /cameraMove\(focus, size, free, foot\)/);
});

test("the round button while the map is still loading moves nothing and is no touch: the first place is still to come", () => {
  const map = readFileSync(join(import.meta.dirname, "../components/map/AppMap.tsx"), "utf8").replace(/\r\n/g, "\n");
  // Before anything else in there: a touched map would leave out a polite first place.
  assert.match(map, /const recenter = \(\) => \{\s*(?:\/\/[^\n]*\s*)*if \(!ready \|\| !size\) return onRecenter\?\.\(\);/);
  // The effect that shows the first place waits for the same two things.
  assert.match(map, /useEffect\(\(\) => \{\s*if \(!ready \|\| !size\) return;\s*const plan = planFocus\(/);
});

test("the round button shows where the phone is, and hands the map back when the page shows that place too", () => {
  const map = readFileSync(join(import.meta.dirname, "../components/map/AppMap.tsx"), "utf8").replace(/\r\n/g, "\n");
  // After the touch: that would leave the map where it is while the position gets more exact.
  assert.match(
    map,
    /markTouched\(\);\s*camera\.show\(\{ key: "me", type: "center", point: userLocation \}\);\s*(?:\/\/[^\n]*\s*)*if \(movesWithUser\(focus, userLocation\)\) \{\s*focusMemory\.current = \{ \.\.\.focusMemory\.current, touched: false \};\s*\}/,
  );
});

test("wiring: every map of the app is AppMap, and it moves its camera only this way", () => {
  const root = join(import.meta.dirname, "..");
  const files = ["app", "components"].flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".tsx"))
      .map((name) => ({ name, source: readFileSync(join(root, dir, name), "utf8").replace(/\r\n/g, "\n") })),
  );
  assert.deepEqual(files.filter(({ source }) => /<MapView\b/.test(source)).map(({ name }) => name.replace(/\\/g, "/")), ["map/AppMap.tsx"]);
  for (const { name, source } of files) {
    assert.doesNotMatch(source, /\.(animateToRegion|fitToCoordinates|animateCamera|setCamera)\(/, name);
  }
  const map = files.find(({ name }) => name.endsWith("AppMap.tsx"))!.source;
  assert.match(map, /if \(plan\.run && focus\) camera\.show\(focus\);/);
  // What the page asks about is only looked at: the map stays when it can be seen, and keeps its zoom when not.
  assert.match(map, /else if \(plan\.look\) camera\.show\(\{ type: "pan", point: plan\.look \}, true\);/);
  // Nothing to show yet: where the map opens, which Android leaves out.
  assert.match(map, /else if \(!focus && !opened\.current\) \{\s*camera\.show\(\{ key: "opens", type: "center", point: initialRegion, delta: /);
  // A padding from before the map has its size would be lost.
  assert.match(map, /mapPadding=\{size \? padding : undefined\}/);
  assert.match(map, /const markTouched = \(\) => \{[^}]*touched: true \};\s*tapped\.current = null;\s*camera\.stop\(\);\s*onTouch\?\.\(\);\s*\};/);
});

test("every pin has words for a screen reader, which reads a marker's title", () => {
  const map = readFileSync(join(import.meta.dirname, "../components/map/AppMap.tsx"), "utf8").replace(/\r\n/g, "\n");
  assert.match(map, /title=\{name \?\? marker\.accessibilityLabel\}/);
  const pins = [...map.matchAll(/<PinMarker\b[\s\S]*?\n\s*>/g)].map(([pin]) => pin);
  assert.equal(pins.length, 4, "vehicles, terminals, stops and points");
  for (const pin of pins) {
    assert.match(pin, /accessibilityLabel=/);
    assert.doesNotMatch(pin, /\b(title|description)=/);
  }
});

test("a tap shows the name of a stop, of a terminal and of a vehicle that has no card, and of no other pin", () => {
  const map = readFileSync(join(import.meta.dirname, "../components/map/AppMap.tsx"), "utf8").replace(/\r\n/g, "\n");
  assert.match(map, /description=\{name && besidesName\(marker\.accessibilityLabel, name\)\}/);
  assert.match(map, /identifier=\{name && NAME_BUBBLE\}/);
  const named = [...map.matchAll(/<PinMarker\b[\s\S]*?\n\s*>/g)].map(([pin]) => pin).filter((pin) => /\bname=/.test(pin));
  assert.equal(named.length, 3);
  // On Home a tap opens the vehicle's card, and the page itself tells about the passenger's own vehicle.
  assert.match(named[0]!, /name=\{assigned \|\| onPressVehicle \? undefined : pin\.label\}/);
  assert.match(named[1]!, /key=\{`terminal-/);
  assert.match(named[2]!, /key=\{`stop-/);
  for (const pin of named.slice(1)) assert.match(pin, /name=\{pin\.name\}/);
});
