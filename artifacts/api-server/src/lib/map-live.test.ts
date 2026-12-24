import assert from "node:assert/strict";
import test from "node:test";
import { ALL_STOPS, savedLoop, type Place, type StopKey } from "./fixtures/saved-loop";
import { nextStopName, shareFor } from "./map-live";
import { lineForStops, splitSavedLoop } from "./road-line";

/** Release 2, contract 4.3: the parts of the live map that need no database. */

const loop = savedLoop({ lat: 18.2, lon: 121.4 });
const at = loop.at;
const all = loop.stops(ALL_STOPS);
const road = splitSavedLoop(loop.polyline, all.outboundStops, all.returnStops)!.outbound;

/** The next stop of a trip to ASC; `reached` is the last stop where the driver tapped "Arrived". */
function next(where: Place, reached: number, options: { pinned?: readonly StopKey[]; status?: string; hasLine?: boolean } = {}) {
  const stops = loop.stops(options.pinned ?? ALL_STOPS).outboundStops;
  const line = options.hasLine === false ? null : lineForStops(road, stops);
  return nextStopName({ stops, status: options.status ?? "on_route", currentStopIndex: reached }, line, where);
}

test("next stop: by where the e-jeep is, also when \"Arrived\" was forgotten or tapped too early", () => {
  assert.equal(next(at(0, 500), 0), "Dagupan Gym");
  assert.equal(next(at(500, 3500), 0), "Luna NHS", "it has passed the gym");
  assert.equal(next(at(0, 1500), 2), "Luna NHS", "it is not at Luna NHS yet");
  assert.equal(next(at(7900, 5030), 0), "Apayao State College");
});

test("next stop: near a stop the driver's \"Arrived\" decides", () => {
  assert.equal(next(at(0, 960), 0), "Dagupan Gym");
  assert.equal(next(at(0, 1040), 0), "Dagupan Gym");
  assert.equal(next(at(0, 1040), 1), "Luna NHS");
  assert.equal(next(at(8000, 5000), 4), null, "nothing comes after the last stop");
});

test("next stop: a stop without a map pin is never passed by a guess", () => {
  const pinned: StopKey[] = ["capitol", "asc"];
  assert.equal(next(at(500, 3500), 0, { pinned }), "Dagupan Gym");
  assert.equal(next(at(500, 3500), 1, { pinned }), "Luna NHS");
  assert.equal(next(at(500, 3500), 2, { pinned }), "Apayao Provincial Capitol");
  assert.equal(next(at(7900, 5030), 0, { pinned }), "Apayao State College", "it has passed the Capitol, which has a pin");
});

test("next stop: the stop after the last one reached, without a road, off the road, or before the trip leaves", () => {
  assert.equal(next(at(500, 3500), 0, { hasLine: false }), "Dagupan Gym");
  assert.equal(next(at(3000, 0), 1), "Luna NHS");
  assert.equal(next(at(7900, 5030), 0, { status: "boarding" }), "Dagupan Gym");
});

test("everyone who asks within 3 seconds gets the answer of one build", async () => {
  let now = 1_000_000;
  let builds = 0;
  const ask = shareFor(3_000, async () => ++builds, () => now);
  assert.deepEqual(await Promise.all([ask(), ask(), ask()]), [1, 1, 1]);
  now += 2_999;
  assert.equal(await ask(), 1);
  now += 1;
  assert.equal(await ask(), 2);
  now -= 60_000;
  assert.equal(await ask(), 3, "the clock was set back: nobody waits for it to catch up");
});

test("a failed build is not shared with the next person who asks", async () => {
  let builds = 0;
  const ask = shareFor(3_000, async () => {
    if (++builds === 1) throw new Error("no database");
    return "fine";
  }, () => 0);
  await assert.rejects(ask(), /no database/);
  assert.equal(await ask(), "fine");
});
