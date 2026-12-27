import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CAMERA_CHECK_MS, CAMERA_SETTLE_MS, CAMERA_TRIES, createMapCamera, isFramed } from "./map-camera";

const MOVE_MS = 500;

/**
 * Android's map: a change of the padding stops a move that is under way. It
 * shows a place only when a move to it has ended.
 */
function androidMap({ opened = true } = {}) {
  let now = 0;
  let timer: { at: number; run: () => void } | null = null;
  let moving: { to: string; ends: number } | null = null;
  const map = { shows: "pickup", moves: [] as string[], glides: [] as boolean[], tells: true, asked: 0 };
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
    framed: async (to) => {
      map.asked += 1;
      if (!map.tells) throw new Error("no map");
      return map.shows === to;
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
  // Much too far out.
  assert.equal(isFramed([{ x: 170, y: 235 }, { x: 190, y: 215 }], size, covered), false);
});

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("wiring: both maps move their camera only this way, and know their size and padding", () => {
  for (const [file, padding] of [["RouteMap", "mapPadding"], ["LguRouteMap", "padding"]] as const) {
    const src = read(`../components/${file}.tsx`);
    assert.match(src, new RegExp(`const camera = useMapCamera\\(\\w+, ${padding}\\);`), file);
    assert.match(src, /onLayout=\{(camera\.onLayout\}|\(e\) => \{\s*camera\.onLayout\(e\);)/, file);
    // A pinch is not a drag, but it is the driver's own view too.
    assert.match(src, /onRegionChangeStart=\{\(e\) => \{\s*if \((e\.nativeEvent\.isGesture\) camera\.stop\(\);|!e\.nativeEvent\.isGesture\) return;\s*camera\.stop\(\);)/, file);
    assert.match(src, new RegExp(`mapPadding=\\{${padding}\\}`), file);
    assert.doesNotMatch(src, /\.current\??\.(animateToRegion|fitToCoordinates|animateCamera)/, file);
  }
});

test("wiring: the charging map shows its stations, and navigation starts at the street", () => {
  const charging = read("../app/(tabs)/charging.tsx");
  assert.match(charging, /const camera = useMapCamera\(map\);/);
  assert.match(charging, /if \(mapsReady > 0\) camera\.animateToRegion\(region, 400\);\s*\}, \[camera, mapsReady, region\]\);/);
  assert.match(charging, /<MapView\s+ref=\{map\}/);
  assert.match(charging, /onLayout=\{camera\.onLayout\}/);
  assert.match(charging, /onMapReady=\{\(\) => setMapsReady\(\(n\) => n \+ 1\)\}/);
  // Not `animateCamera` with 0: react-native-maps makes half a second of it, and the map flies in from far out.
  const navigation = read("../app/trip/[id]/navigate.tsx");
  assert.match(
    navigation,
    /if \(cameraMoved\.current\) mapRef\.current\.animateCamera\(camera, \{ duration: 800 \}\);\s*else mapRef\.current\.setCamera\(camera\);\s*cameraMoved\.current = true;/,
  );
  assert.equal(navigation.match(/\.animateCamera\(/g)?.length, 1);
});

test("wiring: the offer and trip map is one of them; a finger on it wins, also when the panel changes size", () => {
  assert.match(read("../app/trip/[id].tsx"), /<RouteMap\b[\s\S]*?mapPadding=\{homeMapPadding\(/);
  const map = read("../components/RouteMap.tsx");
  assert.match(map, /onRegionChangeStart=\{\(e\) => \{\s*if \(!e\.nativeEvent\.isGesture\) return;\s*camera\.stop\(\);\s*movedFrom\.current = frame && places;/);
  // Not the frame: the vehicle is part of it, and it would take the driver's own view away every ten metres.
  assert.match(map, /const places = mapPlacesKey\(\[pickup, dropoff, place\?\.point\]\);/);
  assert.match(map, /if \(movedFrom\.current === places\) return;\s*movedFrom\.current = null;\s*camera\.animateToRegion\(frame, 400\);/);
});

test("every pin has words for a screen reader, which reads a marker's title", () => {
  assert.match(read("../components/PinMarker.tsx"), /title=\{name \?\? marker\.accessibilityLabel\}/);
  const files = ["app/(tabs)/charging.tsx", "app/trip/[id]/navigate.tsx", "components/RouteMap.tsx", "components/LguRouteMap.tsx"];
  for (const file of files) {
    const source = read(`../${file}`);
    for (const [pin] of source.matchAll(/<PinMarker\b[\s\S]*?\n\s*>/g)) {
      assert.match(pin, /accessibilityLabel=/, file);
      assert.doesNotMatch(pin, /\b(title|description)=/, file);
    }
    for (const [pin] of source.matchAll(/<Marker\b[\s\S]*?>/g)) assert.match(pin, /\btitle=/, file);
  }
});

test("a tap shows the name of a stop and of a charging station, and of no other pin", () => {
  const pin = read("../components/PinMarker.tsx");
  assert.match(pin, /description=\{name && besidesName\(marker\.accessibilityLabel, name\)\}/);
  assert.match(pin, /identifier=\{name && NAME_BUBBLE\}/);
  const asking = (file: string) =>
    [...read(`../${file}`).matchAll(/<(?:PinMarker|Marker)\b[\s\S]*?>/g)]
      .map(([one]) => one)
      .filter((one) => /\bname=|NAME_BUBBLE/.test(one));
  const stops = asking("components/LguRouteMap.tsx");
  assert.equal(stops.length, 1);
  assert.match(stops[0]!, /name=\{stop\.title\}/);
  const stations = asking("app/(tabs)/charging.tsx");
  assert.equal(stations.length, 1);
  assert.match(stations[0]!, /identifier=\{NAME_BUBBLE\}[\s\S]*title=\{s\.name\}/);
  for (const file of ["components/RouteMap.tsx", "app/trip/[id]/navigate.tsx"]) assert.deepEqual(asking(file), [], file);
});
