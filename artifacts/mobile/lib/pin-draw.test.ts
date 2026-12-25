import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { drawPin, PIN_AGAIN_FOR_MS, PIN_AGAIN_MS, PIN_DRAW_MS } from "./pin-draw";

/** What a pin was told, and when, in ms after its new look. */
function watch(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const told: [number, boolean][] = [];
  let now = 0;
  const stop = drawPin((draws) => told.push([now, draws]));
  const until = (ms: number) => {
    for (; now < ms; ) {
      now += 1;
      t.mock.timers.tick(1);
    }
  };
  return { told, stop, until };
}

test("a pin is drawn for half a second, once more when the map stands still, then never again", (t) => {
  const { told, until } = watch(t);
  until(60_000);
  assert.deepEqual(told, [
    [500, false],
    [1500, true],
    [1600, false],
  ]);
  assert.deepEqual([PIN_DRAW_MS, PIN_AGAIN_MS, PIN_AGAIN_FOR_MS], [500, 1500, 100]);
});

test("the second time comes after a move of the map and the check that follows it", async () => {
  const { CAMERA_CHECK_MS, CAMERA_SETTLE_MS } = await import("./map-camera");
  // hooks/useMapCamera.ts: a move takes 500 ms, and a move that ended wrong is made once more.
  const twoMoves = CAMERA_SETTLE_MS + 500 + CAMERA_CHECK_MS + 500;
  assert.ok(PIN_AGAIN_MS > twoMoves, String(twoMoves));
  // The native side draws every 40 ms.
  assert.ok(PIN_AGAIN_FOR_MS >= 2 * 40);
});

test("a pin that gets another look, or goes, stops the old times", (t) => {
  const { told, stop, until } = watch(t);
  until(700);
  stop();
  until(5_000);
  assert.deepEqual(told, [[500, false]]);
});
