/** When a pin of the map is drawn after its look changed: twice, and never without end. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { drawPin, PIN_AGAIN_FOR_MS, PIN_AGAIN_MS, PIN_DRAW_MS } from "./pin-draw";

/** What a pin was told, and when, in ms after its look changed. */
function watch(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const told: [number, boolean][] = [];
  let now = 0;
  const stop = drawPin((draws) => told.push([now, draws]));
  const until = (ms: number) => {
    while (now < ms) {
      now += 1;
      t.mock.timers.tick(1);
    }
  };
  return { told, stop, until };
}

test("a pin is drawn for 500 ms, for 100 ms more after a second and a half, and then never again", (t) => {
  const { told, until } = watch(t);
  until(60_000);
  assert.deepEqual(told, [
    [500, false],
    [1500, true],
    [1600, false],
  ]);
  // The passenger app has the same names and numbers.
  assert.deepEqual([PIN_DRAW_MS, PIN_AGAIN_MS, PIN_AGAIN_FOR_MS], [500, 1500, 100]);
});

test("a pin that changes again, or goes, stops its old times: before the second drawing and during it", (t) => {
  const early = watch(t);
  early.until(1_000);
  early.stop();
  early.until(10_000);
  assert.deepEqual(early.told, [[500, false]]);
  t.mock.timers.reset();
  const during = watch(t);
  during.until(1_550);
  during.stop();
  during.until(10_000);
  assert.deepEqual(during.told, [
    [500, false],
    [1500, true],
  ]);
});

test("PinMarker: a new look is drawn from the same render on, whatever was said about the old one", () => {
  const pin = readFileSync(new URL("../components/PinMarker.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(pin, /useEffect\(\(\) => drawPin\(\(draws\) => setDrawn\(\{ look, draws \}\)\), \[look\]\);/);
  assert.match(pin, /tracksViewChanges=\{tracksViewChanges \|\| drawn\?\.look !== look \|\| drawn\.draws\}/);
});
