import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { accountTestSkip as skip, createAccountKit, type Account, type AccountKit } from "../lib/account-test-kit";

/**
 * PATCH /incidents/:id for a report that is no SOS: closing it and opening it
 * again. The number of open reports on the overview, and the list of them.
 * Needs TEST_DATABASE_URL.
 */
let kit: AccountKit;

before(async () => {
  if (!skip) kit = await createAccountKit();
});
after(async () => {
  if (!skip) await kit.close();
});

async function reportFrom(reporter: Account, type = "safety_report"): Promise<number> {
  const { rows } = await kit.db.execute<{ id: number }>(kit.sql`
    insert into incident_reports (reporter_id, type, severity, description, status, lat, lon)
    values (${reporter.id}, ${type}, 'high', 'Test', 'open', 18.2, 121.1) returning id`);
  return rows[0]!.id;
}

test("two admins close the same report: the first one stays the one who closed it", { skip }, async () => {
  const [passenger, first, second] = [await kit.createAccount("passenger"), await kit.createAccount("admin"), await kit.createAccount("admin")];
  const id = await reportFrom(passenger);
  try {
    const choose = (admin: Account, status: string) => kit.call("PATCH", `/incidents/${id}`, admin, { status });
    const closed = await choose(first, "resolved");
    assert.deepEqual([closed.status, closed.json.report.resolvedBy], [200, first.id]);
    const again = await choose(second, "resolved");
    assert.equal(again.status, 200);
    assert.deepEqual(again.json.report, closed.json.report, "who closed it, and when");

    const opened = await choose(second, "reviewing");
    assert.deepEqual([opened.json.report.status, opened.json.report.resolvedBy, opened.json.report.resolvedAt], ["reviewing", null, null]);
    assert.equal((await choose(second, "resolved")).json.report.resolvedBy, second.id);

    const lines = (await kit.auditsAbout(passenger)).map(({ actor, action, metadata }) => [actor, action, metadata]);
    const changed = (admin: Account, previousStatus: string, newStatus: string) => [admin.id, "incident.status_changed", { incidentId: id, previousStatus, newStatus }];
    assert.deepEqual(lines, [changed(first, "open", "resolved"), changed(second, "resolved", "reviewing"), changed(second, "reviewing", "resolved")]);
  } finally {
    await kit.db.execute(kit.sql`delete from incident_reports where id = ${id}`);
  }
});

test("the list of what waits: open and no SOS, also when newer things came in since", { skip }, async () => {
  const [driver, passenger, admin] = [await kit.createAccount("driver"), await kit.createAccount("passenger"), await kit.createAccount("admin")];
  const ids: number[] = [];
  const report = async (reporter: Account, type: string, status = "open") => {
    const id = await reportFrom(reporter, type);
    ids.push(id);
    await kit.db.execute(kit.sql`update incident_reports set status = ${status} where id = ${id}`);
    return id;
  };
  const list = async (user: Account, query: string): Promise<number[]> => {
    const { status, json } = await kit.call("GET", `/incidents?${query}`, user);
    assert.equal(status, 200, query);
    return json.reports.map((r: { id: number }) => r.id);
  };
  try {
    const waiting = await report(driver, "flood");
    const read = await report(driver, "fleet_issue", "reviewing");
    const closed = await report(passenger, "safety_report", "resolved");
    const sos = await report(driver, "sos");

    // The newer ones do not take its place: the list is cut after the choice.
    assert.deepEqual(await list(admin, "status=open&withoutSos=true&limit=1"), [waiting]);
    for (const [query, expected] of [
      ["status=open", [sos, waiting]],
      ["status=reviewing", [read]],
      ["status=resolved", [closed]],
      ["withoutSos=true", [closed, read, waiting]],
      ["withoutSos=false", [sos, closed, read, waiting]],
      ["type=sos&withoutSos=true", []],
    ] as const) {
      const got = await list(admin, `${query}&limit=100`);
      assert.deepEqual(got.filter((id) => ids.includes(id)), expected, query);
    }

    // Everybody else: the same choice, among their own.
    assert.deepEqual(await list(driver, "status=open"), [sos, waiting]);
    assert.deepEqual(await list(driver, "status=open&withoutSos=true"), [waiting]);
    assert.deepEqual(await list(passenger, "status=open"), []);

    for (const query of ["status=closed", "withoutSos=1"]) assert.equal((await kit.call("GET", `/incidents?${query}`, admin)).status, 400, query);
  } finally {
    for (const id of ids) await kit.db.execute(kit.sql`delete from incident_reports where id = ${id}`);
  }
});

test("the overview counts an open SOS apart from the other open reports", { skip }, async () => {
  const [driver, admin] = [await kit.createAccount("driver"), await kit.createAccount("admin")];
  const open = async () => {
    const { status, json } = await kit.call("GET", "/analytics/summary", admin);
    assert.equal(status, 200);
    return [json.incidents.open, json.incidents.openWithoutSos] as [number, number];
  };
  const [all, withoutSos] = await open();
  const ids: number[] = [];
  try {
    ids.push(await reportFrom(driver, "sos"));
    assert.deepEqual(await open(), [all + 1, withoutSos], "an SOS");
    ids.push(await reportFrom(driver));
    assert.deepEqual(await open(), [all + 2, withoutSos + 1], "another report");
    assert.equal((await kit.call("PATCH", `/incidents/${ids[1]}`, admin, { status: "reviewing" })).status, 200);
    assert.deepEqual(await open(), [all + 1, withoutSos], "somebody looks at the report");
  } finally {
    for (const id of ids) await kit.db.execute(kit.sql`delete from incident_reports where id = ${id}`);
  }
});
