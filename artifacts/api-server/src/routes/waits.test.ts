import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Request, Response } from "express";
import { GetAdminWaitsResponse, ListStuckTripsResponse } from "@workspace/api-zod";
import { db } from "@workspace/db";
import type { AdminScope } from "../lib/admin-scope";
import { fitsContract as fits } from "../lib/fixtures/fits-contract";
import tripsRouter from "./trips";
import router, { waitsHandler, type WaitsDeps } from "./waits";

const PROVINCE: AdminScope = { kind: "province" };
const LUNA: AdminScope = { kind: "municipality", municipality: "Luna" };
const MORNING = new Date("2026-12-28T01:07:00Z");
const PHONE = "09170000001";

/** Something waits in every part. `asked` hears what was read from the database, and for whom. */
function office(asked: string[] = []): WaitsDeps {
  const part = <T>(name: string, answer: T) => async () => {
    asked.push(name);
    return answer;
  };
  return {
    officePhones: part("officePhones", [{ area: "Flora", phone: PHONE }]),
    reports: part("reports", { count: 3, oldestAt: MORNING, fromPassengers: 2, fromDrivers: 1 }),
    rides: part("rides", { count: 1, oldestAt: MORNING, oldest: { kind: "trip" as const, id: 409, status: "in_progress" } }),
    ejeep: part("ejeep", {
      problems: [{
        kind: "not_left" as const, runId: 5210, serviceDate: "2026-12-28", direction: "to_asc", departureAt: MORNING.toISOString(), startedAt: null,
        people: 6, more: 0, atFirstStop: false,
      }],
    }),
    applications: async (scope) => {
      asked.push(`applications of ${scope.kind === "province" ? "every town" : scope.municipality}`);
      return { count: 2, oldestAt: MORNING };
    },
    emergencyPhones: part("emergencyPhones", [
      { area: "province", kind: "police" as const, phone: PHONE },
      { area: "Luna", kind: "rescue" as const, phone: PHONE },
    ]),
    trackers: part("trackers", { count: 1, oldestAt: MORNING }),
    deletions: part("deletions", { count: 1, oldestAt: MORNING }),
    feedback: part("feedback", { count: 0, oldestAt: null, fromPassengers: 0, fromDrivers: 0 }),
  };
}

/** What an admin gets, as it arrives in the browser; without `deps` the server reads by itself. */
async function ask(scope: AdminScope, deps?: WaitsDeps) {
  const got = { status: 200, body: null as any, headers: {} as Record<string, unknown>, logs: [] as { part: string; err: Error }[] };
  const req = { adminScope: scope, query: { municipality: "Flora" }, log: { warn: (line: any) => got.logs.push(line) } };
  const res = {
    setHeader(name: string, value: unknown) { got.headers[name] = value; },
    status(code: number) { got.status = code; return res; },
    json(answer: unknown) { got.body = JSON.parse(JSON.stringify(answer)); return res; },
  };
  await waitsHandler(deps)(req as unknown as Request, res as unknown as Response, () => assert.fail("nothing goes to the next handler"));
  return got;
}

const fitsContract = (body: unknown) => fits(GetAdminWaitsResponse, body);

test("the province gets every part of the contract, with the time of the check", async () => {
  const before = Date.now();
  const { status, body, headers, logs } = await ask(PROVINCE, office());
  assert.equal(status, 200);
  assert.equal(headers["Cache-Control"], "no-store");
  fitsContract(body);
  assert.deepEqual(Object.keys(body).sort(), Object.keys(GetAdminWaitsResponse.shape).sort());
  const { checkedAt, ...rest } = body;
  assert.ok(Date.parse(checkedAt) >= before && Date.parse(checkedAt) <= Date.now(), checkedAt);
  const oldestAt = MORNING.toISOString();
  assert.deepEqual(rest, {
    municipality: null,
    officePhone: { townsWithout: ["Calanasan", "Conner", "Kabugao", "Luna", "Pudtol", "Santa Marcela"] },
    reports: { count: 3, oldestAt, fromPassengers: 2, fromDrivers: 1 },
    rides: { count: 1, oldestAt, oldest: { kind: "trip", id: 409, status: "in_progress" } },
    ejeep: {
      problems: [{
        kind: "not_left", runId: 5210, serviceDate: "2026-12-28", direction: "to_asc", departureAt: oldestAt, startedAt: null, people: 6, more: 0, atFirstStop: false,
      }],
    },
    applications: { count: 2, oldestAt },
    emergencyPhones: {
      missing: [
        { kind: "rescue", towns: ["Calanasan", "Conner", "Flora", "Kabugao", "Pudtol", "Santa Marcela"] },
        { kind: "hospital", towns: ["Calanasan", "Conner", "Flora", "Kabugao", "Luna", "Pudtol", "Santa Marcela"] },
      ],
    },
    trackers: { count: 1, oldestAt },
    deletions: { count: 1, oldestAt },
    feedback: { count: 0, oldestAt: null, fromPassengers: 0, fromDrivers: 0 },
  });
  assert.deepEqual(logs, []);
});

test("a town admin gets the drivers and the numbers of the own town; nothing else is even read", async () => {
  const asked: string[] = [];
  const { body } = await ask(LUNA, office(asked));
  fitsContract(body);
  assert.deepEqual(Object.keys(body).sort(), ["applications", "checkedAt", "emergencyPhones", "municipality", "officePhone"]);
  assert.equal(body.municipality, "Luna", "the town of the account, whatever the address asks for");
  assert.deepEqual(body.applications, { count: 2, oldestAt: MORNING.toISOString() });
  assert.deepEqual(body.officePhone, { townsWithout: ["Luna"] }, "not the towns that have the same trouble");
  assert.deepEqual(body.emergencyPhones, { missing: [{ kind: "hospital", towns: ["Luna"] }] });
  assert.deepEqual(asked.sort(), ["applications of Luna", "emergencyPhones", "officePhones"]);
});

test("a part that fails is null and in the log, and the others stay as they are", async () => {
  const { checkedAt: _, ...whole } = (await ask(PROVINCE, office())).body;
  const reads = { ...Object.fromEntries(Object.keys(whole).map((part) => [part, part])), officePhone: "officePhones" } as Record<string, keyof WaitsDeps>;
  delete reads.municipality;
  for (const [part, read] of Object.entries(reads)) {
    const broken = async () => { throw new Error("relation does not exist"); };
    const { status, body: { checkedAt, ...body }, logs } = await ask(PROVINCE, { ...office(), [read]: broken });
    assert.equal(status, 200, part);
    fitsContract({ checkedAt, ...body });
    assert.deepEqual(body, { ...whole, [part]: null }, part);
    assert.deepEqual(logs.map((line) => [line.part, line.err.message]), [[part, "relation does not exist"]]);
  }
});

test("a database that does not answer: after 5 seconds the office reads what is known by then", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const asking = ask(PROVINCE, { ...office(), rides: () => new Promise(() => {}) });
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(5_000);
  const { status, body, logs } = await asking;
  assert.equal(status, 200);
  fitsContract(body);
  const known = Object.keys(body).filter((part) => body[part] !== null).sort();
  assert.deepEqual(known, ["checkedAt", "officePhone", "reports"], "what the page shows first is asked first");
  assert.deepEqual(logs.map((line) => [line.part, line.err.message]), [["rides", "no answer in time"]]);
});

test("the office may ask, and nobody else", async () => {
  type Guard = { name: string; handle: (...args: unknown[]) => unknown };
  const { stack } = router as unknown as { stack: { route?: { path: string; methods: Record<string, boolean>; stack: Guard[] } }[] };
  const routes = stack.flatMap((layer) => (layer.route ? [layer.route] : []));
  assert.deepEqual(routes.map(({ path, methods }) => [path, Object.keys(methods)]), [["/admin/waits", ["get"]]]);
  const [signIn, scope, ...answer] = routes[0]!.stack;
  assert.equal(answer.length, 1);

  const pass = async (guard: Guard, req: object) => {
    const got = { status: 0, through: false };
    const res = { status(code: number) { got.status = code; return res; }, json: () => res };
    await guard.handle(req, res, () => { got.through = true; });
    return got;
  };
  assert.deepEqual(await pass(signIn!, { headers: {} }), { status: 401, through: false });
  for (const user of [{ role: "passenger" }, { role: "driver" }, { role: "driver_applicant" }, { role: "developer" }, { role: "municipal_admin", municipality: null }]) {
    assert.deepEqual(await pass(scope!, { user }), { status: 403, through: false }, JSON.stringify(user));
  }
  for (const user of [{ role: "admin" }, { role: "superadmin" }, { role: "municipal_admin", municipality: "Luna" }]) {
    assert.deepEqual(await pass(scope!, { user }), { status: 0, through: true }, JSON.stringify(user));
  }
});

const [RIDER, WILMA, BEN, CORA] = ["1", "2", "3", "4"].map((digit) => `${digit.repeat(8)}-1111-4111-8111-${"1".repeat(12)}`);

/** Plays the database: rows without names of columns, and every date as text, as Postgres sends it. */
function playDatabase(t: TestContext) {
  const rows: [RegExp, unknown[][]][] = [
    [/ from "office_phones"/, [["province", PHONE]]],
    [/ from "incident_reports"/, [[3, "2026-12-28 01:07:00+00", 2, 1]]],
    [/^select count\(\*\)::int from "trips"/, [[2]]],
    [/^select count\(\*\)::int from "walk_up_trips"/, [[1]]],
    [/^select count\(\*\)::int from "fixed_loop_runs"/, [[1]]],
    [/ from "trips"/, [[409, "in_progress", RIDER, WILMA, "Wilma Accad", "2026-12-28 02:45:00+00"]]],
    [/ from "walk_up_trips"/, [[7, "in_progress", BEN, null, "2026-12-28 02:50:00+00"]]],
    [/ from "fixed_loop_runs"/, [[12, "boarding", "EJ-1", CORA, "Cora Bangayan", "2026-12-27 23:00:00.5+00"]]],
    [/ from "driver_profiles"/, [[2, "2026-12-22 05:00:00+00"]]],
    [/ from "emergency_phones"/, []],
    [/ from "tracker_alerts"/, [[0, null]]],
    [/ from "account_deletion_requests"/, [[1, "2026-12-22 06:00:00+00"]]],
    [/ from "app_feedback"/, [[4, "2026-12-27 07:00:00+00", 3, 1]]],
  ];
  const query = async ({ text }: { text: string }) => ({ rows: rows.find(([asked]) => asked.test(text))?.[1] ?? [] });
  const client = (db as unknown as { $client: { query: unknown; connect: unknown } }).$client as { query: typeof query; connect: () => Promise<unknown> };
  t.mock.method(client, "query", query);
  t.mock.method(client, "connect", async () => ({ query, release() {} }));
}

test("what the server reads by itself: the right count in every part, and every date as the contract asks", async (t) => {
  playDatabase(t);
  const { body: { checkedAt, ...body }, logs } = await ask(PROVINCE);
  assert.deepEqual(logs, []);
  fitsContract({ checkedAt, ...body });
  const towns = ["Calanasan", "Conner", "Flora", "Kabugao", "Luna", "Pudtol", "Santa Marcela"];
  assert.deepEqual(body, {
    municipality: null,
    officePhone: { townsWithout: [] },
    reports: { count: 3, oldestAt: "2026-12-28T01:07:00.000Z", fromPassengers: 2, fromDrivers: 1 },
    // Of the three kinds of ride the one that waits longest, and nothing about its driver.
    rides: { count: 4, oldestAt: "2026-12-27T23:00:00.500Z", oldest: { kind: "ejeep", id: 12, status: "boarding" } },
    // This database has no e-jeep.
    ejeep: { problems: [] },
    applications: { count: 2, oldestAt: "2026-12-22T05:00:00.000Z" },
    emergencyPhones: { missing: [{ kind: "police", towns }, { kind: "rescue", towns }, { kind: "hospital", towns }] },
    trackers: { count: 0, oldestAt: null },
    deletions: { count: 1, oldestAt: "2026-12-22T06:00:00.000Z" },
    feedback: { count: 4, oldestAt: "2026-12-27T07:00:00.000Z", fromPassengers: 3, fromDrivers: 1 },
  });
});

test("the list behind the number has the three kinds of ride, with the names of the drivers", async (t) => {
  playDatabase(t);
  const { stack } = tripsRouter as unknown as { stack: { route?: { path: string; stack: { handle: (...args: unknown[]) => unknown }[] } }[] };
  let body: unknown;
  await stack.find((layer) => layer.route?.path === "/admin/trips/stuck")!.route!.stack.at(-1)!.handle({}, { json: (answer: unknown) => { body = JSON.parse(JSON.stringify(answer)); } });
  assert.deepEqual(JSON.parse(JSON.stringify(ListStuckTripsResponse.parse(body))), body);
  assert.deepEqual(body, {
    trips: [{ id: 409, status: "in_progress", passengerId: RIDER, driverId: WILMA, driverName: "Wilma Accad", since: "2026-12-28T02:45:00.000Z" }],
    walkUps: [{ id: 7, status: "in_progress", driverId: BEN, driverName: null, since: "2026-12-28T02:50:00.000Z" }],
    ejeepRuns: [{ id: 12, status: "boarding", unitLabel: "EJ-1", driverId: CORA, driverName: "Cora Bangayan", since: "2026-12-27T23:00:00.500Z" }],
    stuckAfterMinutes: 180,
  });
});
