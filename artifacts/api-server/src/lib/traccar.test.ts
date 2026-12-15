import assert from "node:assert/strict";
import test from "node:test";
import {
  KNOTS_TO_MPS,
  TRACCAR_SECRET_MIN_LENGTH,
  configuredTraccarSecret,
  createWarnLimiter,
  mapTraccarPosition,
  traccarSecretMatches,
  traccarSecretTooShort,
} from "./traccar";

test("a forwarding secret shorter than 24 characters counts as unconfigured", () => {
  assert.equal(TRACCAR_SECRET_MIN_LENGTH, 24);
  assert.equal(configuredTraccarSecret(undefined), null);
  assert.equal(configuredTraccarSecret("   "), null);
  assert.equal(configuredTraccarSecret("x".repeat(23)), null);
  assert.equal(configuredTraccarSecret(` ${"x".repeat(24)} `), "x".repeat(24));
  assert.equal(traccarSecretTooShort(undefined), false);
  assert.equal(traccarSecretTooShort(""), false);
  assert.equal(traccarSecretTooShort("short"), true);
  assert.equal(traccarSecretTooShort("x".repeat(24)), false);
});

test("the warn limiter allows one warning per key per interval", () => {
  const may = createWarnLimiter(10 * 60_000, 3);
  const t0 = 1_000_000;
  assert.equal(may("356307042441013", t0), true);
  assert.equal(may("356307042441013", t0 + 60_000), false);
  assert.equal(may("356307042441013", t0 + 10 * 60_000 - 1), false);
  assert.equal(may("356307042441013", t0 + 10 * 60_000), true);
  assert.equal(may("other", t0 + 60_000), true);
  // The map stays bounded and keeps limiting the newest keys.
  for (let i = 0; i < 10; i++) may(`imei-${i}`, t0 + 11 * 60_000);
  assert.equal(may("imei-9", t0 + 11 * 60_000 + 1), false);
});

test("a string position id is accepted", () => {
  const result = mapTraccarPosition(body({ id: "abc-1" }));
  assert.equal(result.kind, "point");
  if (result.kind === "point") assert.equal(result.point.eventId, "traccar-abc-1");
});

function body(position: Record<string, unknown> = {}, device: Record<string, unknown> = {}) {
  return {
    position: {
      id: 98765,
      deviceId: 12,
      protocol: "teltonika",
      fixTime: "2026-12-15T03:59:30.000+00:00",
      deviceTime: "2026-12-15T03:59:30.000+00:00",
      serverTime: "2026-12-15T03:59:31.000+00:00",
      latitude: 18.0123,
      longitude: 121.1712,
      altitude: 50,
      speed: 10,
      course: 90,
      accuracy: 5,
      valid: true,
      attributes: { power: 12.6, battery: 4.1, batteryLevel: 87, ignition: true, rssi: 4 },
      ...position,
    },
    device: { id: 12, uniqueId: "356307042441013", name: "ETRIKE-01", ...device },
  };
}

test("a valid position maps to a device point", () => {
  const result = mapTraccarPosition(body());
  assert.equal(result.kind, "point");
  if (result.kind !== "point") return;
  assert.equal(result.uniqueId, "356307042441013");
  assert.equal(result.point.eventId, "traccar-98765");
  assert.equal(result.point.capturedAt.toISOString(), "2026-12-15T03:59:30.000Z");
  assert.equal(result.point.lat, 18.0123);
  assert.equal(result.point.lon, 121.1712);
  assert.equal(result.point.headingDegrees, 90);
  assert.equal(result.point.accuracyM, 5);
  assert.equal(result.health.externalVoltage, 12.6);
  assert.equal(result.health.fixTime.toISOString(), "2026-12-15T03:59:30.000Z");
});

test("speed is converted from knots to m/s", () => {
  assert.equal(KNOTS_TO_MPS, 0.514444);
  const result = mapTraccarPosition(body({ speed: 10 }));
  assert.equal(result.kind, "point");
  if (result.kind !== "point") return;
  assert.ok(Math.abs((result.point.speedMps ?? 0) - 5.14444) < 1e-9);
});

test("an impossible speed or course becomes null instead of failing the DB check", () => {
  const result = mapTraccarPosition(body({ speed: 500, course: 400 }));
  assert.equal(result.kind, "point");
  if (result.kind !== "point") return;
  assert.equal(result.point.speedMps, null);
  assert.equal(result.point.headingDegrees, null);
});

test("valid: false is an invalid fix that still carries health", () => {
  const result = mapTraccarPosition(body({ valid: false }));
  assert.equal(result.kind, "invalid");
  if (result.kind !== "invalid") return;
  assert.equal(result.invalid, true);
  assert.equal(result.uniqueId, "356307042441013");
  assert.equal(result.health.externalVoltage, 12.6);
  assert.equal(result.health.batteryPercent, 87);
});

test("0/0 coordinates are an invalid fix", () => {
  const result = mapTraccarPosition(body({ latitude: 0, longitude: 0 }));
  assert.equal(result.kind, "invalid");
});

test("a missing attributes object maps with no voltage or battery", () => {
  const raw = body();
  delete (raw.position as Record<string, unknown>).attributes;
  const result = mapTraccarPosition(raw);
  assert.equal(result.kind, "point");
  if (result.kind !== "point") return;
  assert.equal(result.health.externalVoltage, null);
  assert.equal(result.health.batteryPercent, null);
  assert.equal(result.point.batteryPercent, null);
});

test("accuracy 0 maps to null", () => {
  const result = mapTraccarPosition(body({ accuracy: 0 }));
  assert.equal(result.kind, "point");
  if (result.kind !== "point") return;
  assert.equal(result.point.accuracyM, null);
});

test("batteryLevel is passed through as batteryPercent", () => {
  const result = mapTraccarPosition(body({ attributes: { batteryLevel: 42 } }));
  assert.equal(result.kind, "point");
  if (result.kind !== "point") return;
  assert.equal(result.point.batteryPercent, 42);
  assert.equal(result.health.batteryPercent, 42);
  assert.equal(result.health.externalVoltage, null);
});

test("a body without a device uniqueId or a parseable fixTime is an error", () => {
  assert.equal(mapTraccarPosition({}).kind, "error");
  assert.equal(mapTraccarPosition(body({}, { uniqueId: "" })).kind, "error");
  assert.equal(mapTraccarPosition(body({ fixTime: "yesterday-ish" })).kind, "error");
  assert.equal(mapTraccarPosition(body({ latitude: 123 })).kind, "error");
});

test("the forward secret is compared exactly", () => {
  assert.equal(traccarSecretMatches("s3cret-value", "s3cret-value"), true);
  assert.equal(traccarSecretMatches("s3cret-value", "s3cret-valuf"), false);
  assert.equal(traccarSecretMatches("s3cret-value", "s3cret"), false);
  assert.equal(traccarSecretMatches("s3cret-value", undefined), false);
  assert.equal(traccarSecretMatches("s3cret-value", ""), false);
});
