import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import type { AdminScope } from "./admin-scope";
import {
  canWatchTripStream,
  liveDriversHandler,
  shapeLiveDrivers,
  type LiveDriverRow,
  type LiveDriversDeps,
} from "./fleet-live";

/**
 * The fleet map feed after the owner's 2026-12-17 ruling ("Allow map
 * positions"): a municipal admin sees their own town's drivers WITH
 * positions; never another town's, never a driver with no town, never a
 * passenger's drop-off. Province is unchanged.
 */

const NOW = Date.parse("2026-12-17T08:00:00Z");
const LUNA: AdminScope = { kind: "municipality", municipality: "Luna" };
const PROVINCE: AdminScope = { kind: "province" };

function row(over: Partial<LiveDriverRow> & { userId: string }): LiveDriverRow {
  return {
    fullName: "Driver",
    phone: null,
    vehicleType: "e-trike",
    capacity: 4,
    plateNumber: "ABC 123",
    serviceClass: "etrike",
    municipality: "Luna",
    isOnShift: true,
    isAvailable: true,
    currentLat: 18.1,
    currentLon: 121.2,
    lastLocationAt: new Date(NOW - 30_000),
    vehicleId: null,
    vehicleLat: null,
    vehicleLon: null,
    vehicleLastLocationAt: null,
    rating: 4.5,
    totalTrips: 3,
    activeTripId: null,
    activeTripStatus: null,
    activeTripDropoff: null,
    ...over,
  };
}

const lunaOnTrip = row({ userId: "luna-1", activeTripId: 7, activeTripStatus: "in_progress", activeTripDropoff: "Luna Plaza" });
const lunaIot = row({
  userId: "luna-2",
  vehicleId: "veh-1",
  vehicleLat: 18.2,
  vehicleLon: 121.3,
  vehicleLastLocationAt: new Date(NOW - 10_000),
});
const pudtol = row({ userId: "pudtol-1", municipality: "Pudtol", currentLat: 18.4, currentLon: 121.5 });
const noTown = row({ userId: "none-1", municipality: null, currentLat: 18.5, currentLon: 121.6 });
const ALL = [lunaOnTrip, lunaIot, pudtol, noTown];

test("a municipal admin gets positions for their own town's drivers", () => {
  const drivers = shapeLiveDrivers(ALL, LUNA, NOW);
  const byId = new Map(drivers.map((d) => [d.userId, d]));
  assert.deepEqual([byId.get("luna-1")?.lat, byId.get("luna-1")?.lon], [18.1, 121.2]);
  assert.equal(byId.get("luna-1")?.locationSource, "smartphone_gps");
  // A fresh vehicle IoT fix wins, as for the province.
  assert.deepEqual([byId.get("luna-2")?.lat, byId.get("luna-2")?.lon], [18.2, 121.3]);
  assert.equal(byId.get("luna-2")?.locationSource, "iot_gps");
});

test("other-town and no-town drivers are absent for a municipal admin, even if the query leaked them", () => {
  const drivers = shapeLiveDrivers(ALL, LUNA, NOW);
  assert.deepEqual(drivers.map((d) => d.userId).sort(), ["luna-1", "luna-2"]);
  assert.ok(drivers.every((d) => d.municipality === "Luna"));
  const json = JSON.stringify(drivers);
  for (const leaked of ["pudtol-1", "none-1", "18.4", "18.5"]) assert.ok(!json.includes(leaked), leaked);
  // Another town's scope sees none of Luna's.
  assert.deepEqual(shapeLiveDrivers(ALL, { kind: "municipality", municipality: "Flora" }, NOW), []);
});

test("an active trip's drop-off (the passenger's position) stays null for a municipal admin", () => {
  const [onTrip] = shapeLiveDrivers([lunaOnTrip], LUNA, NOW);
  assert.equal(onTrip?.status, "on_trip");
  assert.deepEqual(onTrip?.activeTrip, { id: 7, status: "in_progress", dropoffAddress: null });
  assert.ok(!JSON.stringify(onTrip).includes("Luna Plaza"));
});

test("province is unchanged: every driver, positions and drop-off", () => {
  const drivers = shapeLiveDrivers(ALL, PROVINCE, NOW);
  assert.deepEqual(drivers.map((d) => d.userId), ["luna-1", "luna-2", "pudtol-1", "none-1"]);
  const byId = new Map(drivers.map((d) => [d.userId, d]));
  assert.equal(byId.get("luna-1")?.activeTrip?.dropoffAddress, "Luna Plaza");
  assert.deepEqual([byId.get("pudtol-1")?.lat, byId.get("pudtol-1")?.lon], [18.4, 121.5]);
  assert.deepEqual([byId.get("none-1")?.lat, byId.get("none-1")?.lon], [18.5, 121.6]);
  assert.equal(byId.get("luna-2")?.status, "available");
  // A stale phone makes an available driver offline, as before.
  const [stale] = shapeLiveDrivers([row({ userId: "s", lastLocationAt: new Date(NOW - 4 * 60_000) })], PROVINCE, NOW);
  assert.equal(stale?.status, "offline");
  assert.equal(stale?.lastSeenSecondsAgo, 240);
});

test("an online e-trike or e-jeep shows available without is_available; a c-trike still needs it", () => {
  const [e, j, c] = shapeLiveDrivers(
    [
      row({ userId: "e", serviceClass: "etrike", isAvailable: false }),
      row({ userId: "j", serviceClass: "ejeep", isAvailable: false }),
      row({ userId: "c", serviceClass: "ctrike", isAvailable: false }),
    ],
    PROVINCE,
    NOW,
  );
  assert.deepEqual([e?.status, j?.status, c?.status], ["available", "available", "offline"]);
  assert.equal(shapeLiveDrivers([row({ userId: "o", isOnShift: false, isAvailable: false })], PROVINCE, NOW)[0]?.status, "offline");
});

interface Captured {
  status: number;
  body: any;
  headers: Record<string, string>;
  loadedScopes: AdminScope[];
  audits: number;
}

async function callLive(req: Record<string, unknown>, rows: LiveDriverRow[] = ALL): Promise<Captured> {
  const got: Captured = { status: 200, body: null, headers: {}, loadedScopes: [], audits: 0 };
  const deps: LiveDriversDeps = {
    // A query that ignored the scope: the handler must still drop other towns.
    load: async (scope) => {
      got.loadedScopes.push(scope);
      return rows;
    },
    audit: async () => {
      got.audits += 1;
    },
    now: () => NOW,
  };
  const res = {
    status(code: number) {
      got.status = code;
      return res;
    },
    json(body: unknown) {
      got.body = body;
      return res;
    },
    setHeader(name: string, value: string) {
      got.headers[name] = value;
      return res;
    },
  };
  await liveDriversHandler(deps)(req as unknown as Request, res as unknown as Response);
  return got;
}

test("a municipal admin can't widen the scope with query parameters or a body", async () => {
  const got = await callLive({
    user: { id: "admin-luna", role: "municipal_admin", municipality: "Luna" },
    adminScope: LUNA,
    query: { municipality: "Pudtol", scope: "province", kind: "province", all: "true" },
    body: { adminScope: { kind: "province" }, municipality: "Pudtol" },
    params: {},
  });
  assert.equal(got.status, 200);
  assert.deepEqual(got.loadedScopes, [LUNA], "the load uses only the server-set scope");
  assert.deepEqual(got.body.drivers.map((d: any) => d.userId).sort(), ["luna-1", "luna-2"]);
  assert.equal(got.body.generatedAt, new Date(NOW).toISOString());
  assert.equal(got.headers["Cache-Control"], "no-store");
  assert.equal(got.audits, 1, "the municipal view is audited (auditMunicipalView in production)");
});

test("the handler fails closed without a server-set scope, whatever the query says", async () => {
  const got = await callLive({
    user: { id: "admin-luna", role: "municipal_admin", municipality: "Luna" },
    query: { scope: "province" },
    params: {},
  });
  assert.equal(got.status, 403);
  assert.deepEqual(got.loadedScopes, []);
  assert.equal(got.audits, 0);
  assert.equal(got.body.drivers, undefined);
});

test("the polled live feed (the fleet map's only stream) never carries another town's position", async () => {
  // Each poll is a fresh call with the same server-set scope.
  for (let poll = 0; poll < 3; poll += 1) {
    const got = await callLive({ adminScope: LUNA, query: { since: String(poll) }, params: {} });
    assert.ok(got.body.drivers.every((d: any) => d.municipality === "Luna"));
  }
  const province = await callLive({ adminScope: PROVINCE, query: {}, params: {} });
  assert.equal(province.body.drivers.length, 4);
});

test("trip SSE stream: passenger, driver and provincial admins only; never a municipal admin", () => {
  const trip = { passengerId: "p1", driverId: "luna-1" };
  assert.equal(canWatchTripStream({ id: "p1", role: "passenger" }, trip), true);
  assert.equal(canWatchTripStream({ id: "luna-1", role: "driver" }, trip), true);
  assert.equal(canWatchTripStream({ id: "a1", role: "admin" }, trip), true);
  assert.equal(canWatchTripStream({ id: "s1", role: "superadmin" }, trip), true);
  // Even for their own town's driver: the stream follows the passenger's ride.
  assert.equal(canWatchTripStream({ id: "m1", role: "municipal_admin" }, trip), false);
  assert.equal(canWatchTripStream({ id: "x", role: "passenger" }, trip), false);
  assert.equal(canWatchTripStream({ id: "d2", role: "driver" }, { passengerId: "p1", driverId: null }), false);
  assert.equal(canWatchTripStream({ id: "dev", role: "developer" }, trip), false);
});
