import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { SQL } from "drizzle-orm";
import { callerAddress } from "../lib/ejeep-test-kit";

/**
 * Our own list of places over HTTP, against a real Postgres with migrations
 * 0034 and 0035. Skipped unless TEST_DATABASE_URL points at a disposable
 * database. The tests add places named "Test <random>" and delete only those.
 * Google is never asked: there is no key.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

/** Inside the service area, and inside Apayao but too far for a ride. */
const NEAR = { lat: 18.32412, lon: 121.37098 };
const FAR = { lat: 17.8, lon: 121.2 };

type Account = { id: string; token: string };
type Answer = { status: number; json: any; headers: Headers };

async function withPlaces(fn: (t: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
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
  delete process.env.GOOGLE_PLACES_API_KEY;
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("../lib/tokens");
  const { default: app } = await import("../app");

  const mark = randomUUID().slice(0, 8);
  const named = (rest: string) => `Test ${mark} ${rest}`;
  const form = (rest: string, change: Record<string, unknown> = {}) => ({
    name: named(rest), otherNames: [], kind: "store", municipality: "Luna", ...NEAR, shown: true, ...change,
  });

  const userIds: string[] = [];
  const account = async (role: string, municipality: string | null = null): Promise<Account> => {
    const email = `places-${randomUUID()}@example.test`;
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
  const list = (user: Account | null) => call("GET", "/admin/places", user);
  const add = (user: Account | null, body: unknown) => call("POST", "/admin/places", user, body);
  const change = (user: Account | null, id: unknown, body: unknown) => call("PUT", `/admin/places/${id}`, user, body);
  /** Adds a place that must be taken, and gives it as saved. */
  const added = async (user: Account, body: unknown) => {
    const { status, json } = await add(user, body);
    assert.equal(status, 201, JSON.stringify(json));
    return json;
  };
  /** Where a passenger finds the place: in the search by its name, by its id, and in the public file. */
  const foundBy = async (passenger: Account, place: { id: number; name: string }) => {
    const search = await call("GET", `/places/search?q=${encodeURIComponent(place.name)}`, passenger);
    const details = await call("GET", `/places/details?placeId=own:${place.id}`, passenger);
    const file = await call("GET", "/places/open-data", null);
    assert.deepEqual([search.status, file.status], [200, 200]);
    assert.ok([200, 404].includes(details.status), String(details.status));
    return {
      search: search.json.predictions.some((p: any) => p.placeId === `own:${place.id}`),
      details: details.status === 200,
      file: file.json.features.some((f: any) => f.id === place.id),
    };
  };

  const stored = async () => {
    const { rows } = await db.execute<{ name: string; municipality: string; shown: boolean }>(
      sql`select name, municipality, shown from places where name like ${`Test ${mark} %`} order by id`,
    );
    return rows;
  };
  const audits = async (user: Account) => {
    const { rows } = await db.execute<{ action: string; metadata: any }>(
      sql`select action, metadata from audit_logs where actor_user_id = ${user.id} order by id`,
    );
    return rows;
  };
  const cleanup = async () => {
    server.close();
    await db.execute(sql`delete from places where name like ${`Test ${mark} %`}`);
    if (!userIds.length) return;
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  };
  return { db, sql, named, form, account, call, list, add, change, added, foundBy, stored, audits, cleanup };
}

const EVERYWHERE = { search: true, details: true, file: true };
const NOWHERE = { search: false, details: false, file: false };

test("who may see and change the list: provincial and municipal admins only", { skip }, async () => {
  await withPlaces(async (t) => {
    const place = await t.added(await t.account("admin"), t.form("Kept"));
    const others: [Account | null, number][] = [[null, 401]];
    for (const role of ["passenger", "driver", "driver_applicant", "developer"]) others.push([await t.account(role), 403]);
    for (const [user, status] of others) {
      assert.equal((await t.list(user)).status, status);
      assert.equal((await t.add(user, t.form("New"))).status, status);
      assert.equal((await t.change(user, place.id, t.form("Changed"))).status, status);
    }
    assert.deepEqual((await t.stored()).map((p) => p.name), [t.named("Kept")]);
    assert.equal((await t.list(await t.account("superadmin"))).status, 200);
  });
});

test("the first places are there, by name, with the circle for the map", { skip }, async () => {
  await withPlaces(async (t) => {
    const { status, json, headers } = await t.list(await t.account("admin"));
    assert.equal(status, 200);
    assert.equal(headers.get("cache-control"), "no-store");
    assert.deepEqual(json.area, { lat: 18.283, lon: 121.372, radiusKm: 20 });
    const { rows: [first] } = await t.db.execute<{ total: number; hidden: number }>(
      t.sql`select count(*)::int as total, (count(*) filter (where not shown))::int as hidden from places where osm_id is not null`,
    );
    assert.deepEqual(first, { total: 185, hidden: 4 });
    assert.ok(json.items.length >= 185);
    const { rows: sorted } = await t.db.execute<{ id: number }>(t.sql`select id from places order by name, municipality`);
    assert.deepEqual(json.items.map((p: any) => p.id), sorted.map((p) => p.id), "by name, then town");
    const hall = json.items.find((p: any) => p.name === "Flora Municipal Hall");
    assert.deepEqual({ ...hall, id: 0, updatedAt: "" }, {
      id: 0, name: "Flora Municipal Hall", otherNames: ["Flora Town Hall"], kind: "office", municipality: "Flora",
      lat: 18.2149186, lon: 121.418213, shown: true, inServiceArea: true, updatedAt: "",
    });
  });
});

test("a provincial admin adds, changes, hides and shows a place again, each with an audit row", { skip }, async () => {
  await withPlaces(async (t) => {
    const admin = await t.account("admin");
    const passenger = await t.account("passenger");
    const body = t.form("Store", { otherNames: ["Aling Test"] });
    const created = await t.add(admin, body);
    assert.equal(created.status, 201);
    assert.equal(created.headers.get("cache-control"), "no-store");
    const { id, updatedAt, ...rest } = created.json;
    assert.deepEqual(rest, { ...body, inServiceArea: true });
    assert.ok(Math.abs(Date.now() - Date.parse(updatedAt)) < 60_000);
    assert.deepEqual((await t.list(admin)).json.items.find((p: any) => p.id === id), created.json, "the list shows the same place");
    const { rows: [pin] } = await t.db.execute(
      t.sql`select ST_X(position) as lon, ST_Y(position) as lat, ST_SRID(position) as srid, updated_by from places where id = ${id}`,
    );
    assert.deepEqual(pin, { ...NEAR, srid: 4326, updated_by: admin.id });
    assert.deepEqual(await t.foundBy(passenger, created.json), EVERYWHERE, "found at once");

    const moved = { ...body, name: t.named("Market"), kind: "market", municipality: "Pudtol", lat: 18.2348 };
    const changed = await t.change(admin, id, moved);
    assert.equal(changed.status, 200);
    assert.equal(changed.headers.get("cache-control"), "no-store");
    assert.deepEqual({ ...changed.json, updatedAt: "" }, { id, ...moved, inServiceArea: true, updatedAt: "" });
    assert.notEqual(changed.json.updatedAt, updatedAt);

    const hidden = await t.change(admin, id, { ...moved, shown: false });
    assert.equal(hidden.json.shown, false);
    assert.deepEqual(await t.foundBy(passenger, hidden.json), NOWHERE);
    assert.equal((await t.change(admin, id, moved)).json.shown, true);
    assert.deepEqual(await t.foundBy(passenger, hidden.json), EVERYWHERE);

    assert.deepEqual(await t.audits(admin), [
      { action: "place.created", metadata: { placeId: id, after: body, scope: "province" } },
      {
        action: "place.updated",
        metadata: {
          placeId: id,
          name: body.name,
          before: { name: body.name, kind: "store", municipality: "Luna", lat: NEAR.lat },
          after: { name: moved.name, kind: "market", municipality: "Pudtol", lat: 18.2348 },
          scope: "province",
        },
      },
      { action: "place.updated", metadata: { placeId: id, name: moved.name, before: { shown: true }, after: { shown: false }, scope: "province" } },
      { action: "place.updated", metadata: { placeId: id, name: moved.name, before: { shown: false }, after: { shown: true }, scope: "province" } },
    ]);
  });
});

test("the same values again change nothing: no audit row, the old date and the old admin", { skip }, async () => {
  await withPlaces(async (t) => {
    const admin = await t.account("admin");
    const other = await t.account("admin");
    const body = t.form("Store", { otherNames: ["One", "Two"] });
    const place = await t.added(admin, body);
    const again = await t.change(other, place.id, { ...body, name: ` ${body.name}  ` });
    assert.deepEqual([again.status, again.json], [200, place]);
    assert.deepEqual(await t.audits(other), []);
    const { rows: [row] } = await t.db.execute(t.sql`select updated_by from places where id = ${place.id}`);
    assert.equal(row!.updated_by, admin.id);
  });
});

test("a municipal admin sees and changes only the places of their own town", { skip }, async () => {
  await withPlaces(async (t) => {
    const province = await t.account("admin");
    const luna = await t.account("municipal_admin", "Luna");
    const pudtol = await t.added(province, t.form("Pudtol Store", { municipality: "Pudtol" }));

    // The town in the form counts for nothing, also in a change.
    const own = await t.added(luna, t.form("Luna Store", { municipality: "Pudtol" }));
    assert.equal(own.municipality, "Luna");
    const hidden = await t.change(luna, own.id, t.form("Luna Store", { municipality: "Pudtol", shown: false }));
    assert.deepEqual([hidden.status, hidden.json.municipality, hidden.json.shown], [200, "Luna", false]);

    const { json } = await t.list(luna);
    assert.ok(json.items.some((p: any) => p.id === own.id), "hidden ones too");
    assert.deepEqual([...new Set(json.items.map((p: any) => p.municipality))], ["Luna"]);

    const before = (await t.audits(luna)).length;
    const refused = await t.change(luna, pudtol.id, t.form("Taken over"));
    assert.deepEqual([refused.status, refused.json], [404, { error: "This place was not found. Load the page again.", code: "PLACE_NOT_FOUND" }]);
    const unknown = await t.change(luna, 2147483647, t.form("Taken over"));
    assert.deepEqual([unknown.status, unknown.json], [refused.status, refused.json], "nobody can learn that it exists");
    assert.deepEqual((await t.list(province)).json.items.find((p: any) => p.id === pudtol.id), pudtol);
    assert.equal((await t.audits(luna)).length, before);
    assert.equal((await t.audits(luna))[0]!.metadata.scope, "municipality:Luna");
  });
});

test("an id no place can have is 404, a bad form is 400, and nothing is saved", { skip }, async () => {
  await withPlaces(async (t) => {
    const admin = await t.account("admin");
    for (const id of ["0", "-1", "abc", "1.5", "2147483648", "99999999999"]) {
      const { status, json, headers } = await t.change(admin, id, t.form("Store"));
      assert.deepEqual([status, json.code, headers.get("cache-control")], [404, "PLACE_NOT_FOUND", "no-store"], id);
    }
    const place = await t.added(admin, t.form("Store"));
    for (const answer of [await t.add(admin, t.form("Pinless", { lat: null })), await t.change(admin, place.id, t.form("Store", { lat: null }))]) {
      assert.deepEqual([answer.status, answer.json], [400, { error: "Tap the map where the place is.", code: "PLACE_INVALID" }]);
    }
    assert.equal((await t.add(admin, undefined)).status, 400, "no body");
    assert.deepEqual((await t.stored()).map((p) => p.name), [t.named("Store")]);
    assert.equal((await t.audits(admin)).length, 1);
  });
});

test("a name comes once in a town, however it is written, and again in another town", { skip }, async () => {
  await withPlaces(async (t) => {
    const admin = await t.account("admin");
    const first = await t.added(admin, t.form("Niño Elementary School"));
    const other = await t.added(admin, t.form("Other"));
    await t.added(admin, t.form("Niño Elementary School", { municipality: "Pudtol" }));

    const same = t.form("nino elem. school");
    const taken = { error: "Luna already has a place with this name.", code: "PLACE_NAME_TAKEN" };
    for (const answer of [await t.add(admin, same), await t.change(admin, other.id, same)]) {
      assert.deepEqual([answer.status, answer.json, answer.headers.get("cache-control")], [409, taken, "no-store"]);
    }
    await t.change(admin, first.id, t.form("Niño Elementary School", { shown: false }));
    const hint = { ...taken, error: `${taken.error} It is hidden: show it again instead.` };
    for (const answer of [await t.add(admin, same), await t.change(admin, other.id, same)]) {
      assert.deepEqual([answer.status, answer.json], [409, hint]);
    }

    assert.equal((await t.change(admin, first.id, same)).status, 200, "its own name written in another way");
    assert.deepEqual((await t.stored()).map((p) => [p.name, p.municipality]), [
      [same.name, "Luna"],
      [other.name, "Luna"],
      [t.named("Niño Elementary School"), "Pudtol"],
    ]);
    assert.equal((await t.audits(admin)).length, 5, "a refused save leaves no audit row");
  });
});

/** Starts the saves while `hold` has the row, so they really meet, then lets them go. */
async function atTheSameMoment(
  t: Awaited<ReturnType<typeof setup>>,
  hold: SQL,
  start: () => Promise<Answer>[],
): Promise<Answer[]> {
  let saves: Promise<Answer>[] = [];
  await assert.rejects(
    t.db.transaction(async (tx) => {
      await tx.execute(hold);
      saves = start();
      const first = await Promise.race([...saves, new Promise((resolve) => setTimeout(resolve, 500, "waiting"))]);
      assert.equal(first, "waiting", "a save waits for the one before it");
      tx.rollback();
    }),
    { message: "Rollback" },
  );
  return Promise.all(saves);
}

test("two admins add the same place at the same moment: one gets it, the other the sentence", { skip }, async () => {
  await withPlaces(async (t) => {
    const province = await t.account("admin");
    const luna = await t.account("municipal_admin", "Luna");
    const { placeKey } = await import("../lib/place-match");
    const answers = await atTheSameMoment(
      t,
      t.sql`insert into places (name, name_key, kind, municipality, position)
        values (${t.named("Store")}, ${placeKey(t.named("Store"))}, 'store', 'Luna', ST_SetSRID(ST_MakePoint(121.37, 18.32), 4326))`,
      () => [t.add(province, t.form("Store")), t.add(luna, t.form("Store"))],
    );
    assert.deepEqual(answers.map((a) => a.status).sort(), [201, 409]);
    assert.equal(answers.find((a) => a.status === 409)!.json.error, "Luna already has a place with this name.");
    assert.equal((await t.stored()).length, 1);
    assert.equal((await t.audits(province)).length + (await t.audits(luna)).length, 1);
  });
});

test("two admins change a place at the same moment: the second audit row begins where the first ended", { skip }, async () => {
  await withPlaces(async (t) => {
    const province = await t.account("admin");
    const luna = await t.account("municipal_admin", "Luna");
    const { id } = await t.added(await t.account("admin"), t.form("Start"));
    const answers = await atTheSameMoment(
      t,
      t.sql`select id from places where id = ${id} for update`,
      () => [t.change(province, id, t.form("One")), t.change(luna, id, t.form("Two"))],
    );
    assert.deepEqual(answers.map((a) => a.status), [200, 200]);
    const changes = [...(await t.audits(province)), ...(await t.audits(luna))].map((a) => a.metadata);
    const first = changes.find((c) => c.before.name === t.named("Start"));
    const second = changes.find((c) => c !== first);
    assert.equal(second.before.name, first.after.name);
    assert.deepEqual((await t.stored()).map((p) => p.name), [second.after.name]);
  });
});

test("a name with odd signs is kept as typed: in the answer, the audit row, the search and the public file", { skip }, async () => {
  await withPlaces(async (t) => {
    const admin = await t.account("admin");
    const passenger = await t.account("passenger");
    const names = { name: t.named(`<b>Niña's "Store"</b>`), otherNames: [`100% Pinoy, "Sari" \\ {1}`, "null", `'); drop table x; --`] };
    const place = await t.added(admin, t.form("", names));
    assert.deepEqual({ name: place.name, otherNames: place.otherNames }, names);
    const { name, otherNames } = (await t.audits(admin))[0]!.metadata.after;
    assert.deepEqual({ name, otherNames }, names);

    const search = await t.call("GET", `/places/search?q=${encodeURIComponent(names.name)}`, passenger);
    assert.deepEqual(search.json, { predictions: [{ placeId: `own:${place.id}`, primary: names.name, secondary: "Luna · © OpenStreetMap" }] });
    const details = await t.call("GET", `/places/details?placeId=own:${place.id}`, passenger);
    assert.deepEqual(details.json, { ...NEAR, address: `${names.name}, Luna, Apayao` });
    const file = await t.call("GET", "/places/open-data", null);
    assert.deepEqual(file.json.features.find((f: any) => f.id === place.id).properties, {
      name: names.name, other_names: names.otherNames, kind: "store", town: "Luna", osm_id: null,
    });
  });
});

test("passengers find neither a hidden place nor one too far away; search and file hold the same places", { skip }, async () => {
  await withPlaces(async (t) => {
    const admin = await t.account("admin");
    const passenger = await t.account("passenger");
    const near = await t.added(admin, t.form("Near"));
    const hidden = await t.added(admin, t.form("Hidden", { shown: false }));
    const far = await t.added(admin, t.form("Far", FAR));
    assert.deepEqual([near.inServiceArea, hidden.inServiceArea, far.inServiceArea], [true, true, false]);
    assert.deepEqual(await t.foundBy(passenger, near), EVERYWHERE);
    assert.deepEqual(await t.foundBy(passenger, hidden), NOWHERE);
    assert.deepEqual(await t.foundBy(passenger, far), NOWHERE);

    const { json: file } = await t.call("GET", "/places/open-data", null);
    const { json: all } = await t.list(admin);
    const findable = all.items.filter((p: any) => p.shown && p.inServiceArea).map((p: any) => p.id);
    assert.deepEqual(file.features.map((f: any) => f.id), findable);
    assert.ok(!JSON.stringify(file).includes(admin.id), "who changed a place is not public");
  });
});
