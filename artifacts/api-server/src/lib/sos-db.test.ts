import assert from "node:assert/strict";
import { test } from "node:test";
import { GetAdminSosResponse } from "@workspace/api-zod";
import { db } from "@workspace/db";
import { logger } from "./logger";
import { isMailConfigured } from "./mailer";
import { adminSosView, adminViews, driverSosView, notifyStaffOfSos } from "./sos-db";

type Row = Parameters<typeof adminSosView>[0];
type Office = Parameters<typeof adminSosView>[2];

const NOW = new Date("2026-12-28T10:06:00Z");
const ago = (seconds: number) => new Date(NOW.getTime() - seconds * 1000);
const [DRIVER, ADMIN, OTHER_DRIVER] = ["1", "2", "3"].map((digit) => `${digit.repeat(8)}-1111-4111-8111-${"1".repeat(12)}`) as [string, string, string];

const PROVINCE: Office["scope"] = { kind: "province" };
const LUNA: Office["scope"] = { kind: "municipality", municipality: "Luna" };
const MARKET = { name: "Luna Public Market", municipality: "Luna", lat: 18.3098, lon: 121.366 } as Office["places"][number];

/** An open SOS of a c-trike driver with three people on board. */
function sos(incident: Partial<Row["sos"]> = {}, more: Partial<Omit<Row, "sos">> = {}): Row {
  return {
    sos: {
      id: 12, reporterId: DRIVER, type: "sos", severity: "critical", status: "open", description: null, photoUrl: null,
      tripId: 410, tripMessageId: null, fixedLoopRunId: null, vehiclePlate: "ABC 123", clientRequestId: "key-of-the-phone",
      lat: 18.3098, lon: 121.366, lastLocationAt: ago(20), createdAt: ago(60),
      acknowledgedBy: null, acknowledgedAt: null, resolvedBy: null, resolvedAt: null, cancelledByReporter: false,
      closingResult: null, closingNote: null, ...incident,
    },
    driverName: "Wilma Accad", driverPhone: "+639171234567", municipality: "Luna", service: "ctrike",
    acknowledgedByName: null, resolvedByName: null,
    tripStatus: "in_progress", tripDriverId: DRIVER, tripPassengers: 3, tripStartedAt: ago(600), passengerName: "Carla Bangayan",
    runStatus: null, runUnitLabel: null, boarded: 0,
    walkUpId: null, walkUpStatus: null, walkUpPassengers: null,
    ...more,
  };
}
const view = (row: Row, scope: Office["scope"] = PROVINCE, places: Office["places"] = [MARKET]) => adminSosView(row, NOW, { scope, places });

test("the office gets exactly what the contract says, open and closed, with much and with little known", () => {
  const nothing = sos(
    { tripId: null, lat: null, lon: null, lastLocationAt: null, vehiclePlate: null },
    { driverName: null, driverPhone: null, municipality: null, service: null, tripStatus: null, tripDriverId: null, tripPassengers: null, tripStartedAt: null, passengerName: null },
  );
  const closed = sos(
    { status: "resolved", acknowledgedBy: ADMIN, acknowledgedAt: ago(40), resolvedBy: ADMIN, resolvedAt: NOW, closingResult: "help_came", closingNote: "The police took him home." },
    { acknowledgedByName: "Rosa Tamayo", resolvedByName: "Rosa Tamayo", walkUpId: 7, walkUpStatus: "completed", walkUpPassengers: 2 },
  );
  const jeep = sos({ tripId: null, fixedLoopRunId: 12 }, { service: "ejeep", tripStatus: null, tripDriverId: null, runStatus: "on_route", runUnitLabel: "EJ-7", boarded: 7 });
  const fields = Object.keys(GetAdminSosResponse.shape.sos.shape).sort();
  for (const row of [sos(), nothing, closed, jeep]) {
    const answer = view(row);
    GetAdminSosResponse.parse({ sos: answer });
    assert.deepEqual(Object.keys(answer).sort(), fields);
  }
  assert.deepEqual(view(nothing).people, null, "not known is not the same as nobody");
  assert.deepEqual(view(jeep).people, { count: 7, state: "on_board" });
});

test("a town admin sees how many people are on board, but never who ordered the ride", () => {
  assert.deepEqual([view(sos()).people, view(sos()).orderedBy], [{ count: 3, state: "on_board" }, "Carla Bangayan"]);
  const town = view(sos(), LUNA);
  assert.deepEqual([town.people, town.orderedBy], [{ count: 3, state: "on_board" }, null]);
  assert.doesNotMatch(JSON.stringify(town), /Carla/);
});

test("a ride that now belongs to another driver tells nothing about this vehicle", () => {
  for (const tripDriverId of [OTHER_DRIVER, null]) {
    const given = view(sos({}, { tripDriverId }));
    assert.deepEqual([given.people, given.orderedBy], [null, null]);
    assert.deepEqual(given.trip, { id: 410, status: "in_progress" });
  }
});

test("a ride from the road that was going on", () => {
  const road = view(sos({ tripId: null }, { tripStatus: null, tripDriverId: null, passengerName: null, walkUpId: 7, walkUpStatus: "in_progress", walkUpPassengers: 2 }));
  assert.deepEqual([road.walkUp, road.people, road.orderedBy], [{ id: 7, status: "in_progress" }, { count: 2, state: "on_board" }, null]);
});

test("the place in words comes with the position; an old position keeps its place and its age", () => {
  assert.deepEqual(view(sos()).latestLocation, {
    lat: 18.3098, lon: 121.366, capturedAt: ago(20).toISOString(), ageSeconds: 20, stale: false,
    near: { name: "Luna Public Market", municipality: "Luna", distanceM: 0, direction: "north" },
  });
  const old = view(sos({ lastLocationAt: ago(7_200) })).latestLocation!;
  assert.deepEqual([old.stale, old.ageSeconds, old.near?.name], [true, 7_200, "Luna Public Market"]);
  assert.deepEqual([view(sos(), LUNA, []).latestLocation!.near, view(sos({ lat: null, lon: null })).latestLocation], [null, null]);
});

test("our list of places is read once, and only for an SOS with a position; without the list the numbers stay", async (t) => {
  t.mock.method(logger, "warn", () => {});
  let reads = 0;
  const names = async (...rows: Row[]) =>
    (await adminViews(PROVINCE, rows, NOW, async () => { reads += 1; return [MARKET]; })).map(({ latestLocation }) => latestLocation?.near?.name);
  const nowhere = sos({ lat: null, lon: null });
  assert.deepEqual([await names(nowhere), reads], [[undefined], 0]);
  assert.deepEqual([await names(sos(), nowhere, sos()), reads], [["Luna Public Market", undefined, "Luna Public Market"], 1]);

  const [blind] = await adminViews(PROVINCE, [sos()], NOW, async () => { throw new Error("the list can't be read"); });
  assert.deepEqual([blind!.latestLocation!.near, blind!.latestLocation!.lat, blind!.driver.name], [null, 18.3098, "Wilma Accad"]);
});

test("a closed SOS says who closed it and how it ended", () => {
  const office = view(sos({ status: "resolved", resolvedBy: ADMIN, resolvedAt: NOW, closingResult: "other", closingNote: "Flat tyre." }, { resolvedByName: "Rosa Tamayo" }), LUNA);
  assert.deepEqual([office.resolvedBy, office.closingResult, office.closingNote], [{ id: ADMIN, name: "Rosa Tamayo" }, "other", "Flat tyre."]);
  const safe = view(sos({ status: "resolved", resolvedBy: DRIVER, resolvedAt: NOW, cancelledByReporter: true }, { resolvedByName: "Wilma Accad" }));
  assert.deepEqual([safe.resolvedBy, safe.cancelledByReporter, safe.closingResult], [{ id: DRIVER, name: "Wilma Accad" }, true, null]);
  assert.equal(view(sos()).resolvedBy, null);
});

test("without a mail account the office still gets the push, and the log says that no e-mail went out", async (t) => {
  delete process.env.SMTP_HOST;
  assert.equal(isMailConfigured(), false);
  const asked: string[] = [];
  const logs: unknown[] = [];
  t.mock.method(logger, "warn", (what: unknown) => { logs.push(what); });
  t.mock.method((db as unknown as { $client: { query: () => unknown } }).$client, "query", async ({ text }: { text: string }) => {
    asked.push(/(?:from|into) "(\w+)"/.exec(text)![1]!);
    return { rows: /from "users"/.test(text) ? [[ADMIN, "admin", null, "ana@example.test"]] : [] };
  });
  await notifyStaffOfSos(12, { driverId: DRIVER, driverName: "Wilma Accad", plate: "ABC 123", municipality: "Luna", raisedAt: NOW });
  assert.deepEqual(asked, ["users", "device_push_tokens"], "nothing is written down: no e-mail was tried");
  assert.deepEqual(logs, [{ sosId: 12 }]);
});

test("the driver's phone never gets what the office wrote about the end", () => {
  const phone = driverSosView(sos({ status: "resolved", resolvedBy: ADMIN, resolvedAt: NOW, closingResult: "false_alarm", closingNote: "He pressed it for fun." }).sos);
  assert.doesNotMatch(JSON.stringify(phone), /closing|false_alarm|for fun/i);
});
