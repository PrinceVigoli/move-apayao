import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { callerAddress } from "../lib/ejeep-test-kit";

/**
 * The numbers of the police, the rescue team and the hospital over HTTP,
 * against a real Postgres with migration 0036. Skipped unless
 * TEST_DATABASE_URL points at a disposable database. The table has one row
 * per area and kind, so each test starts and ends with none.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

const AREAS = ["province", "Calanasan", "Conner", "Flora", "Kabugao", "Luna", "Pudtol", "Santa Marcela"];
const KINDS = ["police", "rescue", "hospital"];
const BAD = "Enter a full number, for example 0917 123 4567 or 078 123 4567, or a short number like 911.";
const LUNA_POLICE = "09170000002";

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
  await db.execute(sql`delete from emergency_phones`);

  const userIds: string[] = [];
  const account = async (role: string, municipality: string | null = null): Promise<Account> => {
    const email = `emergency-${randomUUID()}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(
      sql`insert into users (email, role, municipality) values (${email}, ${role}, ${municipality}) returning id`,
    );
    userIds.push(user!.id);
    return { id: user!.id, token: await signAccessToken({ sub: user!.id, email, role }) };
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
  const list = (user: Account | null) => call("GET", "/admin/emergency-phones", user);
  const save = (user: Account | null, area: string, kind: string, phone: unknown) =>
    call("PUT", `/admin/emergency-phones/${encodeURIComponent(area)}/${encodeURIComponent(kind)}`, user, { phone });

  const stored = async () => {
    const { rows } = await db.execute<{ area: string; kind: string; phone: string }>(
      sql`select area, kind, phone from emergency_phones order by area, kind`,
    );
    return Object.fromEntries(rows.map((r) => [`${r.area} ${r.kind}`, r.phone]));
  };
  const audits = async (user: Account) => {
    const { rows } = await db.execute<{ action: string; metadata: any }>(
      sql`select action, metadata from audit_logs where actor_user_id = ${user.id} order by id`,
    );
    return rows;
  };
  const cleanup = async () => {
    server.close();
    await db.execute(sql`delete from emergency_phones`);
    if (!userIds.length) return;
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  };
  return { db, sql, account, call, list, save, stored, audits, cleanup };
}

test("who may see and change the numbers: provincial and municipal admins only", { skip }, async () => {
  await withOffice(async (t) => {
    assert.equal((await t.list(null)).status, 401);
    assert.equal((await t.save(null, "Luna", "police", LUNA_POLICE)).status, 401);
    for (const role of ["passenger", "driver", "driver_applicant", "developer"]) {
      const user = await t.account(role);
      assert.equal((await t.list(user)).status, 403, role);
      assert.equal((await t.save(user, "Luna", "police", LUNA_POLICE)).status, 403, role);
    }
    assert.deepEqual(await t.stored(), {});
    for (const user of [await t.account("admin"), await t.account("superadmin"), await t.account("municipal_admin", "Luna")]) {
      assert.equal((await t.list(user)).status, 200);
      assert.equal((await t.save(user, "Luna", "police", LUNA_POLICE)).status, 200);
    }
  });
});

test("a provincial admin saves all three numbers of every area and reads them in list order", { skip }, async () => {
  await withOffice(async (t) => {
    const admin = await t.account("admin");
    const empty = await t.list(admin);
    assert.equal(empty.headers.get("cache-control"), "no-store");
    assert.deepEqual(empty.json, { items: [], canEdit: AREAS });

    const typed: Record<string, [string, string]> = {
      police: ["+63 917 000 0002", "09170000002"], rescue: ["9-1-1", "911"], hospital: ["(078) 123-4567", "0781234567"],
    };
    const before = Date.now();
    // The last ones first: the order of the list is not the order of saving.
    for (const area of [...AREAS].reverse()) {
      for (const kind of [...KINDS].reverse()) {
        const { status, json, headers } = await t.save(admin, area, kind, typed[kind]![0]);
        assert.equal(status, 200, `${area} ${kind}`);
        assert.equal(headers.get("cache-control"), "no-store");
        assert.deepEqual({ ...json, updatedAt: null }, { area, kind, phone: typed[kind]![1], updatedAt: null, updatedByArea: "province" });
        assert.ok(Date.parse(json.updatedAt) >= before - 1000 && Date.parse(json.updatedAt) <= Date.now() + 1000, json.updatedAt);
      }
    }
    const { json } = await t.list(admin);
    assert.deepEqual(json.items.map((i: any) => [i.area, i.kind, i.phone]), AREAS.flatMap((area) => KINDS.map((kind) => [area, kind, typed[kind]![1]])));
  });
});

test("a municipal admin reads the numbers of every town and changes only their own", { skip }, async () => {
  await withOffice(async (t) => {
    const province = await t.account("admin");
    const luna = await t.account("municipal_admin", "Luna");
    await t.save(province, "province", "rescue", "911");
    await t.save(province, "Pudtol", "police", "0917 000 0003");

    const seen = await t.list(luna);
    assert.deepEqual(seen.json.canEdit, ["Luna"]);
    assert.deepEqual(seen.json.items.map((i: any) => [i.area, i.kind, i.phone]), [["province", "rescue", "911"], ["Pudtol", "police", "09170000003"]]);

    for (const [area, kind] of [["province", "rescue"], ["province", "police"], ["Pudtol", "police"], ["Santa Marcela", "hospital"]] as const) {
      for (const phone of ["0917 999 9999", null, "not a number"]) {
        const { status, json } = await t.save(luna, area, kind, phone);
        assert.deepEqual([status, json.code], [403, "EMERGENCY_PHONE_NOT_YOURS"], `${area} ${kind}: refused before the number is looked at`);
      }
    }
    assert.deepEqual(await t.stored(), { "Pudtol police": "09170000003", "province rescue": "911" });
    assert.deepEqual(await t.audits(luna), []);

    const own = await t.save(luna, "Luna", "police", LUNA_POLICE);
    assert.deepEqual([own.status, own.json.updatedByArea], [200, "Luna"]);
    const { json } = await t.list(province);
    assert.equal(json.items.find((i: any) => i.area === "Luna").updatedByArea, "Luna", "the province sees who changed it");
  });
});

test("an unknown area or kind is 404, also when the number is good", { skip }, async () => {
  await withOffice(async (t) => {
    const luna = await t.account("municipal_admin", "Luna");
    for (const user of [await t.account("admin"), luna]) {
      for (const [area, kind] of [["Tuguegarao", "police"], ["luna", "police"], ["constructor", "police"], ["Luna", "fire"], ["Luna", "Police"], ["Luna", "constructor"]] as const) {
        const { status, json } = await t.save(user, area, kind, LUNA_POLICE);
        assert.deepEqual([status, json.code, typeof json.error], [404, "EMERGENCY_PHONE_NOT_FOUND", "string"], `${area} ${kind}`);
      }
    }
    assert.deepEqual(await t.stored(), {});
  });
});

test("a bad number is 400 with a plain sentence and changes nothing; so is a body with no number", { skip }, async () => {
  await withOffice(async (t) => {
    const admin = await t.account("admin");
    await t.save(admin, "Luna", "police", LUNA_POLICE);
    for (const phone of ["91", "0911", "12345", "123 4567", "0917 123 456", "call me", "9".repeat(5000), 911, true, ["911"], {}, undefined]) {
      const { status, json } = await t.save(admin, "Luna", "police", phone);
      assert.deepEqual([status, json.error, json.code], [400, BAD, "EMERGENCY_PHONE_INVALID"], JSON.stringify(phone)?.slice(0, 40));
    }
    assert.equal((await t.call("PUT", "/admin/emergency-phones/Luna/police", admin)).status, 400, "no body");
    assert.deepEqual(await t.stored(), { "Luna police": LUNA_POLICE });
    assert.equal((await t.audits(admin)).length, 1);
  });
});

test("every change is audited once; the same number again changes nothing", { skip }, async () => {
  await withOffice(async (t) => {
    const province = await t.account("admin");
    const luna = await t.account("municipal_admin", "Luna");
    const first = await t.save(luna, "Luna", "police", "0917 000 0002");
    // Same number in another form, by another admin: the row still says who really changed it.
    const same = await t.save(province, "Luna", "police", "+63 917 000 0002");
    assert.deepEqual([same.status, same.json], [200, first.json]);
    assert.deepEqual(await t.audits(province), []);

    assert.equal((await t.save(province, "Luna", "police", "117")).json.updatedByArea, "province");
    // An emptied field and null are the same: no number, and the row is gone.
    const emptied = await t.save(luna, "Luna", "police", "  ");
    assert.deepEqual([emptied.status, emptied.json], [200, { area: "Luna", kind: "police", phone: null, updatedAt: null, updatedByArea: null }]);
    assert.equal((await t.save(luna, "Luna", "police", null)).status, 200);
    assert.equal((await t.save(luna, "Luna", "police", "")).status, 200);
    assert.deepEqual(await t.stored(), {});

    assert.deepEqual(await t.audits(luna), [
      { action: "emergency_phone.updated", metadata: { area: "Luna", kind: "police", before: null, after: LUNA_POLICE, scope: "municipality:Luna" } },
      { action: "emergency_phone.updated", metadata: { area: "Luna", kind: "police", before: "117", after: null, scope: "municipality:Luna" } },
    ]);
    assert.deepEqual(await t.audits(province), [
      { action: "emergency_phone.updated", metadata: { area: "Luna", kind: "police", before: LUNA_POLICE, after: "117", scope: "province" } },
    ]);
  });
});

test("changing or removing one number leaves the other kinds and the other areas alone", { skip }, async () => {
  await withOffice(async (t) => {
    const admin = await t.account("admin");
    for (const kind of KINDS) await t.save(admin, "Luna", kind, LUNA_POLICE);
    await t.save(admin, "Pudtol", "police", "09170000003");
    await t.save(admin, "Luna", "police", "117");
    await t.save(admin, "Luna", "rescue", null);
    assert.deepEqual(await t.stored(), { "Luna hospital": LUNA_POLICE, "Luna police": "117", "Pudtol police": "09170000003" });
  });
});

test("two admins save the same empty number at the same moment: both answer, one after the other; another kind does not wait", { skip }, async () => {
  await withOffice(async (t) => {
    const province = await t.account("admin");
    const luna = await t.account("municipal_admin", "Luna");
    // Both saves start while a third change is not finished, so they really meet.
    let saves: Promise<Answer>[] = [];
    await t.db.transaction(async (tx) => {
      await tx.execute(t.sql`select pg_advisory_xact_lock(hashtext('emergency-phone:Luna:police'))`);
      saves = [t.save(province, "Luna", "police", "0917 000 0008"), t.save(luna, "Luna", "police", "0917 000 0009")];
      const first = await Promise.race([...saves, new Promise((resolve) => setTimeout(resolve, 500, "waiting"))]);
      assert.equal(first, "waiting", "a save waits for the one before it");
      assert.equal((await t.save(luna, "Luna", "hospital", "0781234567")).status, 200);
    });
    const answers = await Promise.all(saves);
    assert.deepEqual(answers.map((a) => a.status), [200, 200]);
    const changes = [...(await t.audits(province)), ...(await t.audits(luna))].map((a) => a.metadata).filter((c) => c.kind === "police");
    const first = changes.find((c) => c.before === null);
    const second = changes.find((c) => c !== first);
    assert.equal(second.before, first.after, "the second change saw the first");
    assert.equal((await t.stored())["Luna police"], second.after);
  });
});

test("the number still names the town after the admin's account is gone", { skip }, async () => {
  await withOffice(async (t) => {
    const province = await t.account("admin");
    const luna = await t.account("municipal_admin", "Luna");
    await t.save(luna, "Luna", "police", LUNA_POLICE);
    await t.db.execute(t.sql`delete from audit_logs where actor_user_id = ${luna.id}`);
    await t.db.execute(t.sql`delete from users where id = ${luna.id}`);
    const [row] = (await t.list(province)).json.items;
    assert.deepEqual([row.phone, row.updatedByArea], [LUNA_POLICE, "Luna"]);
  });
});
