import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { GetAdminWaitsResponse, ListStuckTripsResponse } from "@workspace/api-zod";
import { accountTestSkip as skip, createAccountKit, type Account, type AccountKit } from "../lib/account-test-kit";

/**
 * GET /admin/waits against a real Postgres: what counts as waiting, since when,
 * and for whom; and GET /admin/trips/stuck, the list behind the number of the
 * rides. Needs TEST_DATABASE_URL.
 *
 * Other rows may be in the database, so every count is compared with the one
 * before. What must count is from 2001 to 2004, older than anything else; what
 * must not count is from 2000, so that it would also show as the oldest.
 */
const NEVER = "2000-01-01T00:00:00.000Z";
const FIRST = "2001-02-03T04:05:06.789Z";
const SECOND = "2002-03-04T05:06:07.000Z";
const THIRD = "2003-04-05T06:07:08.000Z";
const FOURTH = "2004-05-06T07:08:09.000Z";
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const TOWNS = ["Calanasan", "Conner", "Flora", "Kabugao", "Luna", "Pudtol", "Santa Marcela"];

let kit: AccountKit;
/** The rows of the running test, to be taken away again. */
const made: { table: string; id: string | number }[] = [];

before(async () => {
  if (!skip) kit = await createAccountKit();
});
after(async () => {
  if (!skip) await kit.close();
});

async function add(table: string, row: Record<string, string | number | null>): Promise<any> {
  const { db, sql } = kit;
  const columns = sql.join(Object.keys(row).map((name) => sql.identifier(name)), sql`, `);
  const values = sql.join(Object.values(row).map((value) => sql`${value}`), sql`, `);
  const { rows } = await db.execute<{ id: string | number }>(sql`insert into ${sql.identifier(table)} (${columns}) values (${values}) returning id`);
  made.push({ table, id: rows[0]!.id });
  return rows[0]!.id;
}
const change = (table: string, id: string | number, column: string, value: string) =>
  kit.db.execute(kit.sql`update ${kit.sql.identifier(table)} set ${kit.sql.identifier(column)} = ${value} where id = ${id}`);

/** The newest first, so that nothing still points at a row that goes. */
async function removeAll() {
  for (const { table, id } of made.splice(0).reverse()) {
    await kit.db.execute(kit.sql`delete from ${kit.sql.identifier(table)} where id = ${id}`);
  }
}
async function removePhones() {
  await kit.db.execute(kit.sql`delete from office_phones`);
  await kit.db.execute(kit.sql`delete from emergency_phones`);
}

async function person(role: string, name: string | null = null): Promise<Account> {
  const account = await kit.createAccount(role);
  if (name) await kit.db.execute(kit.sql`update users set full_name = ${name} where id = ${account.id}`);
  return account;
}
async function townAdmin(town: string): Promise<Account> {
  const account = await kit.createAccount("municipal_admin");
  await kit.db.execute(kit.sql`update users set municipality = ${town} where id = ${account.id}`);
  return account;
}

/** Exactly what the contract names, and every date as `toISOString` writes it: a date of another form comes out changed. */
const inContractForm = (schema: { parse(value: unknown): unknown }, json: unknown) =>
  assert.deepEqual(JSON.parse(JSON.stringify(schema.parse(json))), json);

async function waits(user: Account) {
  const { status, json } = await kit.call("GET", "/admin/waits", user);
  assert.equal(status, 200);
  inContractForm(GetAdminWaitsResponse, json);
  return json;
}
/** How many the page behind the button shows. It gets at most 100 at once. */
async function shown(user: Account, address: string, list: string): Promise<number> {
  const { status, json } = await kit.call("GET", `${address}&limit=100`, user);
  assert.equal(status, 200, address);
  return json[list].length;
}

test("reports: the open ones that are no SOS, by who sent them", { skip }, async () => {
  const [admin, passenger, driver, applicant] = [await person("admin"), await person("passenger"), await person("driver"), await person("driver_applicant")];
  const report = (reporter: Account, created_at: string, row: Record<string, string> = {}) =>
    add("incident_reports", { reporter_id: reporter.id, type: "safety_report", severity: "high", lat: 18.2, lon: 121.1, status: "open", created_at, ...row });
  try {
    const { reports: none } = await waits(admin);
    await report(driver, NEVER, { type: "sos", severity: "critical" });
    await report(passenger, NEVER, { status: "reviewing" });
    await report(passenger, NEVER, { status: "resolved" });
    assert.deepEqual((await waits(admin)).reports, none, "an SOS, and two reports that somebody has read");

    await report(passenger, SECOND);
    await report(driver, FIRST, { type: "fleet_issue" });
    await report(applicant, THIRD, { type: "flood" });
    assert.deepEqual((await waits(admin)).reports, {
      count: none.count + 3,
      oldestAt: FIRST,
      fromPassengers: none.fromPassengers + 1,
      fromDrivers: none.fromDrivers + 2,
    });
    assert.equal(await shown(admin, "/incidents?status=open&withoutSos=true", "reports"), Math.min(none.count + 3, 100));
  } finally {
    await removeAll();
  }
});

test("new drivers: the province counts every town, a town only its own, both the same as their page", { skip }, async () => {
  const [admin, luna, flora] = [await person("admin"), await townAdmin("Luna"), await townAdmin("Flora")];
  const all = async () => {
    const counted = [];
    for (const user of [admin, luna, flora]) {
      const { applications } = await waits(user);
      const page = await kit.call("GET", "/admin/drivers/applications", user);
      assert.equal(applications.count, page.json.counts.pending, "the number on the page");
      counted.push(applications);
    }
    return counted;
  };
  const driver = async (municipality: string | null, approval_status: string, created_at: string) => {
    const user = await person("driver_applicant");
    await add("driver_profiles", { user_id: user.id, vehicle_type: "e-trike", service_class: "etrike", approval_status, municipality, created_at });
    return user;
  };
  try {
    const none = await all();
    for (const answered of ["approved", "rejected", "revoked"]) await driver("Luna", answered, NEVER);
    assert.deepEqual(await all(), none, "drivers who have their answer");

    await driver("Luna", "pending", FOURTH);
    const switchedOff = await driver("Luna", "pending", THIRD);
    await kit.db.execute(kit.sql`update users set is_active = false where id = ${switchedOff.id}`);
    await driver("Flora", "pending", SECOND);
    await driver(null, "pending", FIRST);
    assert.deepEqual(await all(), [
      { count: none[0].count + 4, oldestAt: FIRST },
      { count: none[1].count + 2, oldestAt: THIRD },
      { count: none[2].count + 1, oldestAt: SECOND },
    ]);
  } finally {
    await removeAll();
  }
});

test("accounts to delete: asked for or being looked at, not the ones that are done", { skip }, async () => {
  const admin = await person("admin");
  const request = async (status: string, requested_at: string, completed_at: string | null = null) =>
    add("account_deletion_requests", { user_id: (await person("passenger")).id, status, requested_at, completed_at });
  try {
    const { deletions: none } = await waits(admin);
    await request("completed", NEVER, FIRST);
    assert.deepEqual((await waits(admin)).deletions, none);

    await request("pending", SECOND);
    await request("reviewing", FIRST);
    assert.deepEqual((await waits(admin)).deletions, { count: none.count + 2, oldestAt: FIRST });
    assert.equal(await shown(admin, "/account-deletion/requests?status=open", "requests"), Math.min(none.count + 2, 100));
  } finally {
    await removeAll();
  }
});

test("messages about the app: the open ones, by who wrote them", { skip }, async () => {
  const [admin, passenger, driver] = [await person("admin"), await person("passenger"), await person("driver")];
  const message = (reporter: Account, status: string, created_at: string) =>
    add("app_feedback", { reporter_id: reporter.id, category: "other", message: "The map is slow on my phone.", status, created_at });
  try {
    const { feedback: none } = await waits(admin);
    await message(passenger, "reviewing", NEVER);
    await message(driver, "resolved", NEVER);
    assert.deepEqual((await waits(admin)).feedback, none);

    await message(passenger, "open", SECOND);
    await message(passenger, "open", THIRD);
    await message(driver, "open", FIRST);
    assert.deepEqual((await waits(admin)).feedback, {
      count: none.count + 3,
      oldestAt: FIRST,
      fromPassengers: none.fromPassengers + 2,
      fromDrivers: none.fromDrivers + 1,
    });
    assert.equal(await shown(admin, "/feedback?status=open", "feedback"), Math.min(none.count + 3, 100));
  } finally {
    await removeAll();
  }
});

test("tracker alerts: still true and not acknowledged, the same number as on their page", { skip }, async () => {
  const admin = await person("admin");
  const tracker = async () => {
    const mark = randomUUID().slice(0, 8);
    const vehicle_id = await add("fleet_vehicles", { plate_number: `W-${mark}`, vehicle_type: "e-trike" });
    const device_id = await add("gps_devices", { external_id: `waits-${mark}`, vehicle_id, token_hash: "unused" });
    return (kind: string, started_at: string, row: Record<string, string> = {}) => add("tracker_alerts", { device_id, vehicle_id, kind, started_at, ...row });
  };
  const counted = async () => {
    const { trackers } = await waits(admin);
    const page = await kit.call("GET", "/admin/tracker-alerts", admin);
    assert.equal(trackers.count, page.json.unacknowledgedOpenCount, "the number on the page");
    return trackers;
  };
  try {
    const none = await counted();
    const known = await tracker();
    await known("silent", NEVER, { ended_at: FIRST });
    await known("power_cut", NEVER, { acknowledged_at: FIRST });
    assert.deepEqual(await counted(), none);

    const alert = await tracker();
    await alert("silent", SECOND);
    await alert("power_cut", FIRST);
    assert.deepEqual(await counted(), { count: none.count + 2, oldestAt: FIRST });
  } finally {
    await removeAll();
  }
});

const STOPS = JSON.stringify([{ key: "a", name: "A" }, { key: "b", name: "B" }]);

/** An e-jeep and its driver. The returned function adds a trip; it has a driver of its own only from the moment it starts. */
async function ejeep(driver: Account) {
  const mark = `waits-${randomUUID().slice(0, 8)}`;
  const route_id = await add("loop_routes", { name: mark });
  const vehicle_id = await add("loop_vehicles", { route_id, driver_id: driver.id, status: "idle" });
  const service_id = await add("fixed_loop_services", { key: mark, name: mark, vehicle_id, unit_label: "EJ-9", outbound_stops: STOPS, return_stops: STOPS });
  return (status: string, departure_at: string, row: Record<string, string> = {}) =>
    add("fixed_loop_runs", {
      service_id, vehicle_id, unit_label: "EJ-9", service_date: departure_at.slice(0, 10), direction: "to_asc", departure_at,
      arrival_at: new Date(Date.parse(departure_at) + 3_600_000).toISOString(), stops: STOPS, status, ...row,
    });
}

test("rides that nobody has ended: the number is the length of the list, and the oldest is the one that waits longest", { skip }, async () => {
  const admin = await person("admin");
  const trip = async (status: string, row: Record<string, string>) => {
    const passenger = await person("passenger");
    const id = await add("trips", { passenger_id: passenger.id, pickup_lat: 18.2, pickup_lon: 121.1, dropoff_lat: 18.3, dropoff_lon: 121.2, status, ...row });
    return { id, passengerId: passenger.id };
  };
  const walkUp = (driver: Account, status: string, started_at: string, row: Record<string, string | number> = {}) =>
    add("walk_up_trips", { driver_id: driver.id, service_class: "ctrike", passenger_count: 1, client_request_id: randomUUID(), status, started_at, ...row });

  /** The number on the first page and the list behind its button, asked one after the other. */
  const both = async () => {
    const { rides } = await waits(admin);
    const { status, json } = await kit.call("GET", "/admin/trips/stuck", admin);
    assert.equal(status, 200);
    inContractForm(ListStuckTripsResponse, json);
    const lists = [json.trips, json.walkUps, json.ejeepRuns] as { since: string }[][];
    assert.equal(rides.count, lists.flat().length);
    assert.equal(rides.oldestAt, lists.flatMap((list) => list[0]?.since ?? []).sort()[0] ?? null);
    return { rides, list: json };
  };

  try {
    const none = await both();
    const [ben, eva, cora, dan, fay, gil] = [
      await person("driver", "Ben Tolentino"), await person("driver"), await person("driver", "Cora Bangayan"),
      await person("driver", "Dan Agcaoili"), await person("driver", "Fay Lucas"), await person("driver", "Gil Bueno"),
    ];

    await trip("completed", { created_at: NEVER, started_at: NEVER, completed_at: NEVER });
    await trip("cancelled", { created_at: NEVER, cancelled_at: NEVER, cancelled_by_role: "system" });
    await trip("in_progress", { created_at: NEVER, driver_id: eva.id, started_at: minutesAgo(170) });
    await walkUp(ben, "completed", NEVER, { ended_at: NEVER, fare: 40 });
    await walkUp(eva, "in_progress", minutesAgo(170));
    const [earlyBird, latecomer] = [await ejeep(gil), await ejeep(cora)];
    for (const [status, day] of [["scheduled", "01"], ["completed", "02"], ["cancelled", "03"]] as const) {
      await earlyBird(status, `2000-01-${day}T00:00:00.000Z`);
    }
    await earlyBird("boarding", minutesAgo(170));
    assert.deepEqual(await both(), none, "what has ended, what never began, and what began less than 3 hours ago");

    const onTheWay = await trip("in_progress", { created_at: NEVER, driver_id: ben.id, started_at: SECOND });
    const searching = await trip("requested", { created_at: THIRD });
    const fromTheRoad = await walkUp(dan, "in_progress", THIRD);
    const stillBoarding = await latecomer("boarding", FIRST);
    // Dan started this trip; since then the e-jeep has been given to Fay.
    const onTheRoad = await (await ejeep(fay))("on_route", NEVER, { started_at: FOURTH, driver_id: dan.id });

    const { rides, list } = await both();
    assert.equal(rides.count, none.rides.count + 5);
    assert.deepEqual([rides.oldestAt, rides.oldest], [FIRST, { kind: "ejeep", id: stillBoarding, status: "boarding" }]);
    // Oldest first, so the ones of this test stand on top.
    assert.deepEqual(list.trips.slice(0, 2), [
      { ...onTheWay, status: "in_progress", driverId: ben.id, driverName: "Ben Tolentino", since: SECOND },
      { ...searching, status: "requested", driverId: null, driverName: null, since: THIRD },
    ]);
    assert.deepEqual(list.walkUps[0], { id: fromTheRoad, status: "in_progress", driverId: dan.id, driverName: "Dan Agcaoili", since: THIRD });
    assert.deepEqual(list.ejeepRuns.slice(0, 2), [
      { id: stillBoarding, status: "boarding", unitLabel: "EJ-9", driverId: cora.id, driverName: "Cora Bangayan", since: FIRST },
      { id: onTheRoad, status: "on_route", unitLabel: "EJ-9", driverId: dan.id, driverName: "Dan Agcaoili", since: FOURTH },
    ]);

    await change("walk_up_trips", fromTheRoad, "started_at", "2000-06-01T00:00:00.000Z");
    assert.deepEqual((await both()).rides.oldest, { kind: "walk_up", id: fromTheRoad, status: "in_progress" });
    await change("trips", onTheWay.id, "started_at", NEVER);
    assert.deepEqual((await both()).rides.oldest, { kind: "trip", id: onTheWay.id, status: "in_progress" });
  } finally {
    await removeAll();
  }
});

test("phone numbers: a town waits while neither the town nor the province has one", { skip }, async () => {
  const [admin, luna, flora] = [await person("admin"), await townAdmin("Luna"), await townAdmin("Flora")];
  const missing = async (user: Account) => {
    const { officePhone, emergencyPhones } = await waits(user);
    return [officePhone.townsWithout, Object.fromEntries(emergencyPhones.missing.map(({ kind, towns }: { kind: string; towns: string[] }) => [kind, towns]))];
  };
  const office = (area: string) => kit.db.execute(kit.sql`insert into office_phones (area, phone) values (${area}, '09170000001')`);
  const emergency = (area: string, kind: string) => kit.db.execute(kit.sql`insert into emergency_phones (area, kind, phone) values (${area}, ${kind}, '911')`);
  const without = (town: string) => TOWNS.filter((name) => name !== town);
  try {
    await removePhones();
    assert.deepEqual(await missing(admin), [TOWNS, { police: TOWNS, rescue: TOWNS, hospital: TOWNS }]);
    assert.deepEqual(await missing(luna), [["Luna"], { police: ["Luna"], rescue: ["Luna"], hospital: ["Luna"] }]);

    await office("Flora");
    await emergency("Flora", "hospital");
    await emergency("province", "police");
    assert.deepEqual(await missing(admin), [without("Flora"), { rescue: TOWNS, hospital: without("Flora") }]);
    assert.deepEqual(await missing(luna), [["Luna"], { rescue: ["Luna"], hospital: ["Luna"] }]);
    assert.deepEqual(await missing(flora), [[], { rescue: ["Flora"] }]);

    await office("province");
    await emergency("province", "rescue");
    await emergency("province", "hospital");
    for (const user of [admin, luna, flora]) assert.deepEqual(await missing(user), [[], {}]);
  } finally {
    await removePhones();
  }
});

test("who may ask, and what a town gets of it", { skip }, async () => {
  assert.equal((await kit.call("GET", "/admin/waits", null)).status, 401);
  for (const role of ["passenger", "driver", "driver_applicant", "developer"]) {
    assert.equal((await kit.call("GET", "/admin/waits", await person(role))).status, 403, role);
  }
  for (const role of ["admin", "superadmin"]) {
    const answer = await waits(await person(role));
    assert.equal(answer.municipality, null);
    assert.deepEqual(Object.keys(answer).sort(), Object.keys(GetAdminWaitsResponse.shape).sort());
    assert.ok(Object.values(answer).filter((part) => part === null).length === 1, "every part could be checked");
  }
  const luna = await townAdmin("Luna");
  const { json } = await kit.call("GET", "/admin/waits?municipality=Flora", luna);
  assert.deepEqual(Object.keys(json).sort(), ["applications", "checkedAt", "emergencyPhones", "municipality", "officePhone"]);
  assert.equal(json.municipality, "Luna", "the town comes from the account");
  const { rows } = await kit.db.execute(kit.sql`select id from audit_logs where actor_user_id = ${luna.id}`);
  assert.deepEqual(rows, [], "nothing about a person was read, so nothing is written down");
});
