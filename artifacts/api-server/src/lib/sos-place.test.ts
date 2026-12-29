import assert from "node:assert/strict";
import { test } from "node:test";
import { NEAR_PLACE_MAX_M, nearestPlace } from "./sos-place";

const TUMOG = { name: "Tumog", municipality: "Luna" as const, lat: 18.3, lon: 121.4 };
/** One degree of latitude, on the globe the server counts with. */
const METRES_PER_DEGREE = (6_371_000 * Math.PI) / 180;

/** The point so many metres from `place`, `degrees` clockwise from north. */
function away(place: { lat: number; lon: number }, metres: number, degrees: number) {
  const turn = (degrees * Math.PI) / 180;
  return {
    lat: place.lat + (metres * Math.cos(turn)) / METRES_PER_DEGREE,
    lon: place.lon + (metres * Math.sin(turn)) / (METRES_PER_DEGREE * Math.cos((place.lat * Math.PI) / 180)),
  };
}

test("the way goes from the place to the phone, in whole metres", () => {
  const near = nearestPlace([TUMOG], away(TUMOG, 450, 180));
  assert.deepEqual(near, { name: "Tumog", municipality: "Luna", distanceM: 450, direction: "south" });
});

test("eight directions, each 45 degrees wide", () => {
  const words = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
  for (const [i, word] of words.entries()) {
    for (const off of [-22, 0, 22]) {
      assert.equal(nearestPlace([TUMOG], away(TUMOG, 1_000, i * 45 + off))!.direction, word, `${i * 45 + off} degrees`);
    }
  }
  assert.equal(nearestPlace([TUMOG], away(TUMOG, 1_000, 23))!.direction, "northeast");
  assert.equal(nearestPlace([TUMOG], away(TUMOG, 1_000, -23))!.direction, "northwest");
});

test("the nearest place wins, whatever its town; of two that are as near, the first", () => {
  const market = { name: "Public Market", municipality: "Pudtol" as const, ...away(TUMOG, 900, 90) };
  const phone = away(TUMOG, 600, 90);
  assert.equal(nearestPlace([TUMOG, market], phone)!.name, "Public Market");
  assert.equal(nearestPlace([market, TUMOG], phone)!.name, "Public Market");
  const twin = { ...TUMOG, name: "Tumog Chapel" };
  assert.equal(nearestPlace([TUMOG, twin], phone)!.name, "Tumog");
  assert.equal(nearestPlace([twin, TUMOG], phone)!.name, "Tumog Chapel");
});

test("no place within 5 km, or no place at all: nothing is said", () => {
  assert.equal(NEAR_PLACE_MAX_M, 5_000);
  assert.equal(nearestPlace([TUMOG], away(TUMOG, 4_999, 270))!.distanceM, 4_999);
  assert.equal(nearestPlace([TUMOG], away(TUMOG, 5_001, 270)), null);
  assert.equal(nearestPlace([], TUMOG), null);
});

test("a phone right on the place is 0 metres away", () => {
  assert.equal(nearestPlace([TUMOG], TUMOG)!.distanceM, 0);
});
