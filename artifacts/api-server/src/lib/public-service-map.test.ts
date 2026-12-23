import assert from "node:assert/strict";
import test from "node:test";
import { ejeepPublicStops } from "./public-service-map";

test("e-jeep public stops: outbound, then return-only stops, pins or null", () => {
  assert.deepEqual(
    ejeepPublicStops({
      outboundStops: [{ key: "a", name: "Market", lat: 18.2, lon: 121.1 }, { key: "b", name: "Gym" }],
      returnStops: [{ key: "b", name: "Gym" }, { key: "c", name: "Chapel", lat: 18.21, lon: 121.11 }, { key: "a", name: "Market" }],
    }),
    [{ name: "Market", lat: 18.2, lon: 121.1 }, { name: "Gym", lat: null, lon: null }, { name: "Chapel", lat: 18.21, lon: 121.11 }],
  );
});
