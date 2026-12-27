import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { callerAddress } from "../lib/ejeep-test-kit";

/**
 * Office phone numbers over HTTP, against a real Postgres with migration
 * 0033. Skipped unless TEST_DATABASE_URL points at a disposable database.
 * The table has one row per area, so each test starts and ends with none.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

const AREAS = ["province", "Calanasan", "Conner", "Flora", "Kabugao", "Luna", "Pudtol", "Santa Marcela"];
const BAD = "Enter a full number, for example 0917 123 4567 or 078 123 4567.";
const PROVINCE_PHONE = "09170000001";
const LUNA_PHONE = "09170000002";

type Account = { id: string; token: string };
type Answer = { status: number; json: any; headers: Headers };

async function withOffice(fn: (t: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const t = await setup();
  try {
    await fn(t);
  } finally {
    await t.cleanup();
  }
}

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("../lib/tokens");
  const { default: app } = await import("../app");
  await db.execute(sql`delete from office_phones`);

  const userIds: string[] = [];
  const account = async (role: string, municipality: string | null = null): Promise<Account> => {
    const email = `office-${randomUUID()}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(
      sql`insert into users (email, role, municipality) values (${email}, ${role}, ${municipality}) returning id`,
    );
    userIds.push(user!.id);
    return { id: user!.id, token: await signAccessToken({ sub: user!.id, email, role }) };
  };
  /** A driver of `town`; an applicant waits for approval, or was refused or taken off the road. */
  const driver = async (town: string | null, status: "approved" | "pending" | "rejected" | "revoked" = "approved", serviceClass = "etrike") => {
    const user = await account(status === "approved" ? "driver" : "driver_applicant");
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number, plate_number)
      values (${user.id}, 'e-trike', ${serviceClass}, ${status}, ${town}, 'LIC', 'PLATE')`);
    return user;
  };

  app.set("trust proxy", 1);
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const call = async (method: string, path: string, user: Account | null, body?: unknown): Promise<Answer> => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: { ...callerAddress, "content-type": "application/json", ...(user && { authorization: `Bearer ${user.token}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers };
  };
  const list = (user: Account | null) => call("GET", "/admin/office-phones", user);
  const save = (user: Account | null, area: string, phone: unknown) =>
    call("PUT", `/admin/office-phones/${encodeURIComponent(area)}`, user, { phone });
  const driverNumber = (user: Account | null) => call("GET", "/driver/office-phone", user);

  const stored = async () => {
    const { rows } = await db.execute<{ area: string; phone: string }>(sql`select area, phone from office_phones order by area`);
    return Object.fromEntries(rows.map((r) => [r.area, r.phone]));
  };
  const audits = async (user: Account) => {
    const { rows } = await db.execute<{ action: string; metadata: any }>(
      sql`select action, metadata from audit_logs where actor_user_id = ${user.id} order by id`,
    );
    return rows;
  };
  const cleanup = async () => {
    server.close();
    await db.execute(sql`delete from office_phones`);
    if (!userIds.length) return;
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${ids})`);
    await db.execute(sql`delete from driver_profiles where user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  };
  return { db, sql, account, driver, call, list, save, driverNumber, stored, audits, cleanup };
}

test("who may see and change the numbers: provincial and municipal admins only", { skip }, async () => {
  await withOffice(async (t) => {
    assert.equal((await t.list(null)).status, 401);
    assert.equal((await t.save(null, "Luna", LUNA_PHONE)).status, 401);
    const others = [await t.account("passenger"), await t.account("developer"), await t.driver("Luna"), await t.driver("Luna", "pending")];
    for (const user of others) {
      assert.equal((await t.list(user)).status, 403);
      assert.equal((await t.save(user, "Luna", LUNA_PHONE)).status, 403);
    }
    assert.deepEqual(await t.stored(), {});
    for (const role of ["admin", "superadmin"]) {
      const user = await t.account(role);
      assert.equal((await t.list(user)).status, 200, role);
      assert.equal((await t.save(user, "Luna", LUNA_PHONE)).status, 200, role);
    }
  });
});

test("a provincial admin sees 8 rows, province first, and changes all of them", { skip }, async () => {
  await withOffice(async (t) => {
    const admin = await t.account("admin");
    const empty = await t.list(admin);
    assert.equal(empty.headers.get("cache-control"), "no-store");
    assert.deepEqual(empty.json, {
      items: AREAS.map((area) => ({ area, phone: null, updatedAt: null, updatedByArea: null })),
      canEdit: AREAS,
    });

    const before = Date.now();
    const typed = ["0917 000 0001", "+63 917 000 0001", "(078) 123-4567", "0917-000-0001", "0917.000.0001", "02 8123 4567", "+63 78 123 4567", "09170000001"];
    const kept = ["09170000001", "09170000001", "0781234567", "09170000001", "09170000001", "0281234567", "0781234567", "09170000001"];
    for (const [i, area] of AREAS.entries()) {
      const { status, json } = await t.save(admin, area, typed[i]);
      assert.equal(status, 200, area);
      assert.deepEqual({ ...json, updatedAt: null }, { area, phone: kept[i], updatedAt: null, updatedByArea: "province" });
      assert.ok(Date.parse(json.updatedAt) >= before - 1000 && Date.parse(json.updatedAt) <= Date.now() + 1000, json.updatedAt);
      const { json: again } = await t.list(admin);
      assert.deepEqual(again.items[i], json, "the list shows the same row");
    }
    assert.deepEqual(await t.stored(), Object.fromEntries(AREAS.map((area, i) => [area, kept[i]])));
  });
});

test("a municipal admin sees the province and their own town, and changes only their own", { skip }, async () => {
  await withOffice(async (t) => {
    const province = await t.account("admin");
    const luna = await t.account("municipal_admin", "Luna");
    await t.save(province, "province", PROVINCE_PHONE);
    await t.save(province, "Pudtol", "0917 000 0003");

    const seen = await t.list(luna);
    assert.equal(seen.status, 200);
    assert.deepEqual(seen.json.canEdit, ["Luna"]);
    assert.deepEqual(seen.json.items.map((i: any) => [i.area, i.phone]), [["province", PROVINCE_PHONE], ["Luna", null]]);
    assert.ok(!JSON.stringify(seen.json).includes("Pudtol"), "no other town leaks");

    for (const area of ["province", "Pudtol", "Santa Marcela"]) {
      assert.equal((await t.save(luna, area, "0917 999 9999")).status, 403, area);
      assert.equal((await t.save(luna, area, null)).status, 403, area);
      assert.equal((await t.save(luna, area, "911")).status, 403, `${area}: refused before the number is looked at`);
    }
    assert.equal((await t.save(luna, "Tuguegarao", LUNA_PHONE)).status, 404);
    assert.deepEqual(await t.stored(), { province: PROVINCE_PHONE, Pudtol: "09170000003" });
    assert.deepEqual(await t.audits(luna), []);

    const own = await t.save(luna, "Luna", LUNA_PHONE);
    assert.equal(own.status, 200);
    assert.equal(own.json.updatedByArea, "Luna");
    const { json } = await t.list(province);
    assert.equal(json.items.find((i: any) => i.area === "Luna").updatedByArea, "Luna", "the province sees who changed it");
  });
});

test("an unknown area is 404, also when the number is good", { skip }, async () => {
  await withOffice(async (t) => {
    const admin = await t.account("admin");
    for (const area of ["Tuguegarao", "luna", "Province", "constructor"]) {
      const { status, json } = await t.save(admin, area, LUNA_PHONE);
      assert.equal(status, 404, area);
      assert.equal(typeof json.error, "string");
    }
    assert.deepEqual(await t.stored(), {});
  });
});

test("a bad number is 400 with a plain sentence and changes nothing; so is a body with no number", { skip }, async () => {
  await withOffice(async (t) => {
    const admin = await t.account("admin");
    await t.save(admin, "Luna", LUNA_PHONE);
    const audited = (await t.audits(admin)).length;
    for (const phone of ["911", "8888", "123 4567", "0917 123 456", "0917 123 45678", "call me", "0".repeat(5000), 9170000002, true, ["09170000002"], {}, undefined]) {
      const { status, json } = await t.save(admin, "Luna", phone);
      assert.equal(status, 400, JSON.stringify(phone)?.slice(0, 40));
      assert.equal(json.error, BAD);
    }
    assert.equal((await t.call("PUT", "/admin/office-phones/Luna", admin)).status, 400, "no body");
    assert.deepEqual(await t.stored(), { Luna: LUNA_PHONE });
    assert.equal((await t.audits(admin)).length, audited);
  });
});

test("every change is audited once; the same number again changes nothing", { skip }, async () => {
  await withOffice(async (t) => {
    const province = await t.account("admin");
    const luna = await t.account("municipal_admin", "Luna");
    const first = await t.save(luna, "Luna", "0917 000 0002");
    // Same number in another form, by another admin: the row still says who really changed it.
    const same = await t.save(province, "Luna", "+63 917 000 0002");
    assert.equal(same.status, 200);
    assert.deepEqual(same.json, first.json);
    assert.deepEqual(await t.audits(province), []);

    assert.equal((await t.save(province, "Luna", "078 123 4567")).json.updatedByArea, "province");
    // An emptied field and null are the same: no number, and the row is gone.
    const emptied = await t.save(luna, "Luna", "  ");
    assert.deepEqual([emptied.status, emptied.json], [200, { area: "Luna", phone: null, updatedAt: null, updatedByArea: null }]);
    assert.deepEqual(await t.stored(), {});
    assert.equal((await t.save(luna, "Luna", null)).status, 200);
    assert.equal((await t.save(luna, "Luna", "")).status, 200);

    assert.deepEqual(await t.audits(luna), [
      { action: "office_phone.updated", metadata: { area: "Luna", before: null, after: LUNA_PHONE, scope: "municipality:Luna" } },
      { action: "office_phone.updated", metadata: { area: "Luna", before: "0781234567", after: null, scope: "municipality:Luna" } },
    ]);
    assert.deepEqual(await t.audits(province), [
      { action: "office_phone.updated", metadata: { area: "Luna", before: LUNA_PHONE, after: "0781234567", scope: "province" } },
    ]);
  });
});

test("two admins save an empty row at the same moment: both answer, one after the other", { skip }, async () => {
  await withOffice(async (t) => {
    const province = await t.account("admin");
    const luna = await t.account("municipal_admin", "Luna");
    // Both saves start while a third change of Luna is not finished, so they really meet.
    let saves: Promise<Answer>[] = [];
    await t.db.transaction(async (tx) => {
      await tx.execute(t.sql`select pg_advisory_xact_lock(hashtext('office-phone:Luna'))`);
      saves = [t.save(province, "Luna", "0917 000 0008"), t.save(luna, "Luna", "0917 000 0009")];
      const first = await Promise.race([...saves, new Promise((resolve) => setTimeout(resolve, 500, "waiting"))]);
      assert.equal(first, "waiting", "a save waits for the one before it");
    });
    const answers = await Promise.all(saves);
    assert.deepEqual(answers.map((a) => a.status), [200, 200]);
    const changes = [...(await t.audits(province)), ...(await t.audits(luna))].map((a) => a.metadata);
    const first = changes.find((c) => c.before === null);
    const second = changes.find((c) => c !== first);
    assert.equal(second.before, first.after, "the second change saw the first");
    assert.deepEqual(await t.stored(), { Luna: second.after });
  });
});

test("a driver gets their town's number, else the provincial one, else none", { skip }, async () => {
  await withOffice(async (t) => {
    const province = await t.account("admin");
    const lgu = await t.driver("Luna", "approved", "ejeep");
    const ctrike = await t.driver("Pudtol", "approved", "ctrike");
    const waiting = await t.driver("Luna", "pending");
    const refused = await t.driver("Luna", "rejected");
    const revoked = await t.driver("Luna", "revoked");
    const noTown = await t.driver(null);
    const noProfile = await t.account("driver_applicant");
    const numberOf = async (user: Account) => {
      const { status, json, headers } = await t.driverNumber(user);
      assert.equal(status, 200);
      assert.deepEqual(Object.keys(json), ["phone"], "only the number, nothing about who set it");
      assert.equal(headers.get("cache-control"), "no-store");
      return json.phone;
    };
    const everybody = [lgu, ctrike, waiting, refused, revoked, noTown, noProfile];

    for (const user of everybody) assert.equal(await numberOf(user), null, "both are empty");

    await t.save(province, "province", PROVINCE_PHONE);
    for (const user of everybody) assert.equal(await numberOf(user), PROVINCE_PHONE);

    await t.save(province, "Luna", LUNA_PHONE);
    for (const user of [lgu, waiting, refused, revoked]) assert.equal(await numberOf(user), LUNA_PHONE);
    for (const user of [ctrike, noTown, noProfile]) assert.equal(await numberOf(user), PROVINCE_PHONE);
    assert.equal((await t.call("GET", "/driver/office-phone?area=Luna&municipality=Luna", ctrike)).json.phone, PROVINCE_PHONE, "own data only");

    await t.save(province, "province", null);
    assert.equal(await numberOf(lgu), LUNA_PHONE);
    assert.equal(await numberOf(noTown), null);
  });
});

test("only a driver or an applicant asks for the driver's number", { skip }, async () => {
  await withOffice(async (t) => {
    assert.equal((await t.driverNumber(null)).status, 401);
    for (const [role, town] of [["passenger", null], ["admin", null], ["superadmin", null], ["developer", null], ["municipal_admin", "Luna"]] as const) {
      assert.equal((await t.driverNumber(await t.account(role, town))).status, 403, role);
    }
  });
});

test("the row still names the town after the admin's account is gone", { skip }, async () => {
  await withOffice(async (t) => {
    const province = await t.account("admin");
    const luna = await t.account("municipal_admin", "Luna");
    await t.save(luna, "Luna", LUNA_PHONE);
    await t.db.execute(t.sql`delete from audit_logs where actor_user_id = ${luna.id}`);
    await t.db.execute(t.sql`delete from users where id = ${luna.id}`);
    const row = (await t.list(province)).json.items.find((i: any) => i.area === "Luna");
    assert.deepEqual([row.phone, row.updatedByArea], [LUNA_PHONE, "Luna"]);
  });
});
