import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import type { AdminScope } from "../lib/admin-scope";
import { LEGACY_DEFAULT_FARE_POLICY } from "../lib/fare";
import { buildTrikeExport, type TripExportDocument } from "../lib/trip-export";
import { DriverNotFound } from "../lib/trip-export-db";
import router, { adminTripExportHandler, ownTripExportHandler, type TripExportAudit, type TripExportDeps } from "./driver-trip-export";

// Today in Manila, so the handler's own clock accepts the range.
const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
const compact = today.replaceAll("-", "");
const LUNA: AdminScope = { kind: "municipality", municipality: "Luna" };
const DRIVER_ID = "11111111-2222-4333-8444-555555555555";

interface Captured {
  status: number;
  body: unknown;
  headers: Record<string, string>;
  loads: { driverId: string; scope?: AdminScope; from: string; to: string }[];
  audits: TripExportAudit[];
  rendered: string[];
  docs: TripExportDocument[];
  generatedBy: (string | undefined)[];
}

async function run(
  handler: (deps: TripExportDeps) => (req: Request, res: Response) => Promise<void>,
  req: Record<string, unknown>,
  load?: TripExportDeps["load"],
): Promise<Captured> {
  const got: Captured = { status: 0, body: null, headers: {}, loads: [], audits: [], rendered: [], docs: [], generatedBy: [] };
  const deps: TripExportDeps = {
    load:
      load ??
      (async (driverId, range, now, scope) => {
        got.loads.push({ driverId, scope, from: range.startDate, to: range.endDate });
        return buildTrikeExport({
          driver: { name: "Juan", plate: "ABC 123" },
          range: { from: range.startDate, to: range.endDate },
          trips: [],
          walkUps: [],
          generatedAt: now,
        });
      }),
    audit: async (values) => {
      got.audits.push(values);
    },
    render: async (format, doc, _out, generatedBy) => {
      got.rendered.push(format);
      got.docs.push(doc);
      got.generatedBy.push(generatedBy);
    },
  };
  const res = {
    headersSent: false,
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
  await handler(deps)(req as unknown as Request, res as unknown as Response);
  return got;
}

const own = (query: Record<string, unknown>) => run(ownTripExportHandler, { user: { id: "driver-1", role: "driver" }, query, params: {} });

test("a driver's export streams the file under move-trips-<from>-<to> and writes the audit row", async () => {
  const got = await own({ from: today, to: today, format: "pdf" });
  assert.equal(got.status, 200);
  assert.equal(got.headers["Content-Type"], "application/pdf");
  assert.equal(got.headers["Content-Disposition"], `attachment; filename="move-trips-${compact}-${compact}.pdf"`);
  assert.equal(got.headers["Access-Control-Expose-Headers"], "Content-Disposition");
  assert.deepEqual(got.rendered, ["pdf"]);
  assert.deepEqual(got.audits, [
    { actorUserId: "driver-1", action: "driver.trips_exported", metadata: { from: today, to: today, format: "pdf" } },
  ]);
  // The driver is always the signed-in account.
  assert.equal(got.loads[0]!.driverId, "driver-1");
  assert.equal(got.loads[0]!.scope, undefined);
});

test("a driver cannot name another driver: the query is ignored for identity", async () => {
  const got = await own({ from: today, to: today, format: "xlsx", id: DRIVER_ID, driverId: DRIVER_ID });
  assert.equal(got.loads[0]!.driverId, "driver-1");
  assert.equal(got.headers["Content-Type"], "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
});

test("a bad request is 400 with no load, no audit and no file", async () => {
  for (const query of [
    { from: today, to: today },
    { from: today, to: today, format: "csv" },
    { from: "2020-01-01", to: today, format: "pdf" }, // more than 366 days
    { from: "2999-01-01", to: "2999-01-02", format: "pdf" }, // from in the future
  ]) {
    const got = await own(query);
    assert.equal(got.status, 400, JSON.stringify(query));
    assert.deepEqual(got.loads, []);
    assert.deepEqual(got.audits, []);
    assert.deepEqual(got.rendered, []);
  }
});

test("an account with no driver profile is 404 and is not audited", async () => {
  const got = await run(
    ownTripExportHandler,
    { user: { id: "u-1" }, query: { from: today, to: today, format: "pdf" }, params: {} },
    async () => {
      throw new DriverNotFound();
    },
  );
  assert.equal(got.status, 404);
  assert.deepEqual(got.audits, []);
});

const admin = (user: Record<string, unknown>, params: Record<string, unknown>, scope: AdminScope | undefined, load?: TripExportDeps["load"]) =>
  run(adminTripExportHandler, { user: { id: "admin-1", ...user }, adminScope: scope, query: { from: today, to: today, format: "xlsx" }, params }, load);

test("the admin export is generated by the admin, the driver's own by the driver (no override)", async () => {
  const got = await admin({ role: "municipal_admin", fullName: " Maria Admin ", email: "m@x.test" }, { id: DRIVER_ID }, LUNA);
  assert.deepEqual(got.generatedBy, ["Maria Admin"]);
  const noName = await admin({ role: "municipal_admin", fullName: "  ", email: "m@x.test" }, { id: DRIVER_ID }, LUNA);
  assert.deepEqual(noName.generatedBy, ["m@x.test"]);
  const mine = await own({ from: today, to: today, format: "xlsx" });
  assert.deepEqual(mine.generatedBy, [undefined]);
});

test("the admin export passes the account's scope and audits the driver and the scope", async () => {
  const got = await admin({ role: "municipal_admin" }, { id: DRIVER_ID }, LUNA);
  assert.equal(got.status, 200);
  assert.deepEqual(got.loads[0], { driverId: DRIVER_ID, scope: LUNA, from: today, to: today });
  assert.deepEqual(got.audits, [
    {
      actorUserId: "admin-1",
      action: "admin.driver_trips_exported",
      targetUserId: DRIVER_ID,
      metadata: { from: today, to: today, format: "xlsx", scope: "municipality:Luna" },
    },
  ]);
});

test("the file for the admin of a town does not say where a passenger got off; the province's and the driver's own do", async () => {
  const load: TripExportDeps["load"] = async (_driverId, range, now, scope) =>
    buildTrikeExport({
      driver: { name: "Juan", plate: "ABC 123" },
      range: { from: range.startDate, to: range.endDate },
      trips: [{
        id: 1, completedAt: now, terminalName: "Luna Terminal", pickupLat: 18.3, pickupLon: 121.37, dropoffLat: 18.2456789, dropoffLon: 121.4123456,
        distanceKm: 3, pickupLegKm: null, travelledKm: 3.2, travelledKmSource: "gps", passengerCount: 1, fareAmount: 64, rating: 5,
        policy: LEGACY_DEFAULT_FARE_POLICY,
      }],
      walkUps: [],
      generatedAt: now,
      forOffice: scope != null,
    });
  const file = ({ docs }: Captured) => ({ headers: docs[0]!.columns.map((c) => c.header), rows: JSON.stringify(docs[0]!.rows) });
  const luna = file(await admin({ role: "municipal_admin" }, { id: DRIVER_ID }, LUNA, load));
  const province = file(await admin({ role: "admin" }, { id: DRIVER_ID }, { kind: "province" }, load));
  const mine = file(await run(ownTripExportHandler, { user: { id: "driver-1", role: "driver" }, query: { from: today, to: today, format: "xlsx" }, params: {} }, load));

  assert.deepEqual(luna.headers, province.headers.filter((h) => h !== "Drop-off"));
  assert.ok(!luna.rows.includes("18.25, 121.41"), "nor in the rows");
  assert.ok(luna.rows.includes("Luna Terminal"), "where they got on stays");
  for (const full of [province, mine]) {
    assert.ok(full.headers.includes("Drop-off"));
    assert.ok(full.rows.includes("18.25, 121.41"));
  }
});

test("a driver outside the admin's town is 404, with no file and no audit", async () => {
  const got = await admin({ role: "municipal_admin" }, { id: DRIVER_ID }, LUNA, async () => {
    throw new DriverNotFound();
  });
  assert.equal(got.status, 404);
  assert.deepEqual(got.audits, []);
  assert.deepEqual(got.rendered, []);
});

test("the admin export fails closed without a scope and rejects a bad id", async () => {
  assert.equal((await admin({}, { id: DRIVER_ID }, undefined)).status, 403);
  assert.equal((await admin({ role: "admin" }, { id: "not-a-uuid" }, { kind: "province" })).status, 400);
});

test("both routes are mounted with auth, and the driver route needs the driver role", () => {
  const layers = (router as unknown as { stack: { route?: { path: string; methods: Record<string, boolean>; stack: unknown[] } }[] }).stack;
  const paths = layers.filter((l) => l.route).map((l) => `${Object.keys(l.route!.methods)[0]} ${l.route!.path}`);
  assert.deepEqual(paths.sort(), ["get /admin/drivers/:id/trips/export", "get /drivers/me/trips/export"]);
  for (const l of layers) {
    // requireAuth, a role or scope guard, a limiter, then the handler.
    assert.equal(l.route!.stack.length, 4, l.route!.path);
  }
});
