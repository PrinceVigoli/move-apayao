import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  coverageLayers,
  coveragePoints,
  decodeGooglePolyline,
  isPublicServiceMap,
} from "./service-map";

const map = {
  ejeep: {
    name: "Pudtol–ASC e-jeep",
    stops: [
      { name: "Pudtol Market", lat: 18.3, lon: 121.3 },
      { name: "Dagupan Gym", lat: null, lon: null },
      { name: "ASC", lat: 18.36, lon: 121.4 },
    ],
  },
  etrikeRoutes: [
    {
      id: 7,
      name: "Luna Loop",
      polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
      stops: [
        { name: "A", lat: 18.31, lon: 121.31 },
        { name: "B", lat: 18.32, lon: 121.32 },
      ],
    },
    {
      id: 8,
      name: "Payanan Loop",
      polyline: null,
      stops: [
        { name: "C", lat: 18.4, lon: 121.4 },
        { name: "D", lat: 18.41, lon: 121.41 },
        { name: "E", lat: 18.42, lon: 121.4 },
      ],
    },
    { id: 9, name: "Empty", polyline: null, stops: [] },
  ],
};

describe("public service map", () => {
  it("decodes Google's documented example polyline", () => {
    assert.deepEqual(decodeGooglePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@"), [
      { lat: 38.5, lng: -120.2 },
      { lat: 40.7, lng: -120.95 },
      { lat: 43.252, lng: -126.453 },
    ]);
  });

  it("a malformed body is refused", () => {
    assert.equal(isPublicServiceMap(map), true);
    assert.equal(isPublicServiceMap({ ejeep: null, etrikeRoutes: [] }), true);
    for (const bad of [
      null,
      [],
      { ejeep: null },
      {
        ejeep: null,
        etrikeRoutes: [{ id: "7", name: "x", polyline: null, stops: [] }],
      },
      {
        ejeep: { name: "x", stops: [{ name: "a", lat: "18", lon: 121 }] },
        etrikeRoutes: [],
      },
    ])
      assert.equal(isPublicServiceMap(bad), false, JSON.stringify(bad));
  });

  it("layers draw from stops when the road line is missing", () => {
    const layers = coverageLayers(map);
    assert.deepEqual(
      layers.map((l) => [l.key, l.kind]),
      [
        ["ejeep", "ejeep"],
        ["etrike-7", "etrike"],
        ["etrike-8", "etrike"],
      ],
    );
    assert.deepEqual(
      layers[0]!.stops.map((s) => s.name),
      ["Pudtol Market", "ASC"],
    );
    assert.deepEqual(layers[0]!.path, [
      { lat: 18.3, lng: 121.3 },
      { lat: 18.36, lng: 121.4 },
    ]);
    assert.equal(layers[1]!.path.length, 3);
    assert.deepEqual(layers[2]!.path, [
      { lat: 18.4, lng: 121.4 },
      { lat: 18.41, lng: 121.41 },
      { lat: 18.42, lng: 121.4 },
      { lat: 18.4, lng: 121.4 },
    ]);
    assert.equal(coveragePoints(layers).length, 2 + 3 + 4);
    assert.deepEqual(coverageLayers(null), []);
    assert.deepEqual(
      coverageLayers({
        ejeep: { name: "x", stops: [{ name: "a", lat: null, lon: null }] },
        etrikeRoutes: [],
      }),
      [],
    );
  });

  it("a garbage polyline falls back to the stops", () => {
    // "_" and "\u0000\u0001" decode to one point; "~~~~~?" x4 decodes to two points with |lat| > 90.
    for (const polyline of ["_", "\u0000\u0001", "~~~~~?".repeat(4)]) {
      const [layer] = coverageLayers({
        ejeep: null,
        etrikeRoutes: [{ ...map.etrikeRoutes[1]!, polyline }],
      });
      assert.deepEqual(
        layer!.path,
        [
          { lat: 18.4, lng: 121.4 },
          { lat: 18.41, lng: 121.41 },
          { lat: 18.42, lng: 121.4 },
          { lat: 18.4, lng: 121.4 },
        ],
        JSON.stringify(polyline),
      );
    }
  });
});
