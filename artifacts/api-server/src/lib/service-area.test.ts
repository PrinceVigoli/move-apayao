import assert from "node:assert/strict";
import test from "node:test";
import {
  getPilotServiceArea,
  haversineKm,
  isInServiceArea,
  serviceCircle,
  validatePilotEndpoints,
  validatePilotTripDistance,
} from "./service-area";

const area = {
  enabled: true,
  label: "test pilot",
  centerLat: 18.283,
  centerLon: 121.372,
  radiusKm: 20,
  minimumTripKm: 0.2,
};

test("Pudtol and Luna pilot endpoints are inside the default radius", () => {
  assert.deepEqual(
    validatePilotEndpoints(
      { lat: 18.2340899, lon: 121.3670283 },
      { lat: 18.3321469, lon: 121.3779476 },
      area,
    ),
    { ok: true },
  );
});

test("endpoint validation identifies the invalid field", () => {
  const result = validatePilotEndpoints(
    { lat: 18.283, lon: 121.372 },
    { lat: 17.5, lon: 121.372 },
    area,
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.field, "dropoff");
});

test("minimum point-to-point distance rejects accidental same-point bookings", () => {
  assert.equal(validatePilotTripDistance(0.05, area).ok, false);
  assert.equal(validatePilotTripDistance(0.5, area).ok, true);
});

test("service area can be disabled explicitly", () => {
  assert.equal(
    getPilotServiceArea({ PILOT_SERVICE_AREA_ENABLED: "false" }).enabled,
    false,
  );
});

test("haversine distance is zero for the same point", () => {
  assert.equal(haversineKm({ lat: 18.2, lon: 121.3 }, { lat: 18.2, lon: 121.3 }), 0);
});

test("the default label passengers read has no word about a trial", () => {
  assert.equal(getPilotServiceArea({}).label, "Pudtol–Luna service area");
  assert.equal(getPilotServiceArea({ PILOT_SERVICE_AREA_LABEL: "  " }).label, "Pudtol–Luna service area");
  const outside = validatePilotEndpoints({ lat: 18.283, lon: 121.372 }, { lat: 17.5, lon: 121.372 }, getPilotServiceArea({}));
  assert.deepEqual(outside, {
    ok: false,
    field: "dropoff",
    message: "Destination must be inside the Pudtol–Luna service area.",
  });
});

test("a place is in the area exactly when a ride can be booked there", () => {
  const center = { lat: 18.283, lon: 121.372 };
  // 0.1798 degrees of latitude are 19.99 km, 0.18 are 20.02 km.
  for (const [point, inside] of [
    [center, true],
    [{ lat: 18.283 + 0.1798, lon: 121.372 }, true],
    [{ lat: 18.283 + 0.18, lon: 121.372 }, false],
    [{ lat: 14.6, lon: 121 }, false],
  ] as const) {
    assert.equal(isInServiceArea(point, area), inside);
    assert.equal(validatePilotEndpoints(point, center, area).ok, inside);
    assert.equal(isInServiceArea(point, { ...area, enabled: false }), true, "no area is set");
  }
});

test("the circle for a map: the area, or the whole province when none is set", () => {
  assert.deepEqual(serviceCircle(area), { lat: 18.283, lon: 121.372, radiusKm: 20 });
  assert.deepEqual(serviceCircle({ ...area, enabled: false }), { lat: 18.0187, lon: 121.1699, radiusKm: 50 });
});
