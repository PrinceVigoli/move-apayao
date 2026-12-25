import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CAMERA_CHECK_MS, CAMERA_TRIES, createMapCamera, showsRegion } from "./map-camera";
import { regionFor, type MapRegion } from "./map-region";

const street = (latitude: number, longitude: number): MapRegion => ({ latitude, longitude, latitudeDelta: 0.003, longitudeDelta: 0.003 });
const DRIVER = street(18.0245, 121.171);
/** What a tall screen shows once the camera is there. */
const THERE = { ...DRIVER, latitudeDelta: 0.0061 };
const HILLS = regionFor([]);

/** A map with its own clock. */
function setup() {
  const moves: { region: MapRegion; ms: number }[] = [];
  let timer: { run: () => void; ms: number } | null = null;
  const camera = createMapCamera({
    move: (region, ms) => moves.push({ region, ms }),
    setTimer: (run, ms) => (timer = { run, ms }),
    clearTimer: () => (timer = null),
  });
  const tick = () => {
    const due = timer;
    timer = null;
    due?.run();
  };
  return { moves, camera, tick, waiting: () => timer?.ms ?? null };
}

test("showsRegion: the same place at about the same zoom", () => {
  assert.equal(showsRegion(THERE, DRIVER), true);
  assert.equal(showsRegion(HILLS, DRIVER), false, "the middle of the province");
  assert.equal(showsRegion({ ...HILLS, latitude: DRIVER.latitude, longitude: DRIVER.longitude }, DRIVER), false, "too far out");
  assert.equal(showsRegion(street(18.03, 121.171), DRIVER), false, "next to it");
  assert.equal(showsRegion(null, DRIVER), false, "the map said nothing yet");
});

test("a move that a change of the padding stopped is made again", () => {
  const { moves, camera, tick, waiting } = setup();
  camera.shown(HILLS, false);
  camera.animateToRegion(DRIVER, 600);
  assert.equal(moves.length, 1);
  assert.equal(waiting(), 600 + CAMERA_CHECK_MS);
  // Stopped where it began.
  camera.shown(HILLS, false);
  tick();
  assert.equal(moves.length, 2);
  assert.deepEqual(moves[1], moves[0]);
  camera.shown(THERE, false);
  tick();
  assert.equal(moves.length, 2, "it is there");
  assert.equal(waiting(), null);
});

test("it does not go on for ever, and only the newest place counts", () => {
  const { moves, camera, tick } = setup();
  camera.animateToRegion(DRIVER, 0);
  for (let i = 0; i < 10; i++) tick();
  assert.equal(moves.length, 1 + CAMERA_TRIES);
  const next = street(18.5, 121.2);
  camera.animateToRegion(DRIVER, 0);
  camera.animateToRegion(next, 0);
  tick();
  assert.deepEqual(moves.at(-1)?.region, next);
});

test("it never works against a finger on the map", () => {
  const { moves, camera, tick } = setup();
  camera.animateToRegion(DRIVER, 600);
  camera.shown(HILLS, true);
  tick();
  assert.equal(moves.length, 1);
  camera.animateToRegion(DRIVER, 600);
  camera.stop();
  tick();
  assert.equal(moves.length, 2);
});

test("wiring: both maps move their camera only this way", () => {
  for (const file of ["RouteMap", "LguRouteMap"]) {
    const src = readFileSync(new URL(`../components/${file}.tsx`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
    assert.match(src, /const camera = useMapCamera\(\w+\);/, file);
    assert.match(src, /onRegionChangeComplete=\{camera\.onRegionChangeComplete\}/, file);
    assert.doesNotMatch(src, /\.current\??\.animateToRegion/, file);
  }
});
