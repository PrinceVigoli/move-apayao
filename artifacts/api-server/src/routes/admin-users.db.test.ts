import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { accountTestSkip as skip, createAccountKit, type Account, type AccountKit, type Answer } from "../lib/account-test-kit";

/** PATCH /admin/users/:id/access: a superadmin switches an office account off and on again. Needs TEST_DATABASE_URL. */
let kit: AccountKit;

before(async () => {
  if (!skip) kit = await createAccountKit();
});
after(async () => {
  if (!skip) await kit.close();
});

const switchTo = (actor: Account | null, id: string, active: unknown): Promise<Answer> => kit.call("PATCH", `/admin/users/${id}/access`, actor, { active });

test("only a superadmin switches an office account", { skip }, async () => {
  const person = await kit.createAccount("municipal_admin");
  assert.equal((await switchTo(null, person.id, false)).status, 401);
  for (const role of ["passenger", "driver", "developer", "municipal_admin", "admin"]) {
    assert.equal((await switchTo(await kit.createAccount(role), person.id, false)).status, 403, role);
  }
  assert.equal((await kit.standing(person)).active, true);
  assert.deepEqual(await kit.auditsAbout(person), []);
});

test("switched off: the person is signed out everywhere at once and has no way back in", { skip }, async () => {
  const superadmin = await kit.createAccount("superadmin");
  const person = await kit.createAccount("municipal_admin");
  const colleague = await kit.createAccount("municipal_admin");
  const sessions = [await kit.startSession(person), await kit.startSession(person)];
  const link = await kit.createLink(person);
  await kit.registerPhone(person);
  for (const start of [kit.startSession, kit.createLink, kit.registerPhone]) await start(colleague);
  assert.equal((await kit.call("GET", "/auth/profile", person)).status, 200);

  const off = await switchTo(superadmin, person.id, false);
  assert.deepEqual([off.status, off.json], [200, { user: { id: person.id, isActive: false } }]);
  assert.deepEqual(await kit.standing(person), { active: false, sessions: 0, links: 0, phones: 0 });
  assert.deepEqual(await kit.standing(colleague), { active: true, sessions: 1, links: 1, phones: 1 }, "nobody else");

  assert.equal((await kit.call("GET", "/auth/profile", person)).status, 401, "a page that is open");
  for (const session of sessions) assert.equal((await kit.renewSession(session)).status, 401);
  const refused = await kit.logIn(person);
  assert.deepEqual([refused.status, refused.json], [403, { error: "This account is switched off. Only a superadmin can switch it on again." }], "the right password");
  assert.equal((await kit.logIn(person, "a wrong password")).status, 401, "nobody else learns that it is switched off");
  assert.equal((await kit.setPassword(link, "a new long password")).status, 400, "a link from before");
  assert.equal((await kit.call("POST", "/auth/forgot-password", null, { email: person.email })).status, 200, "the same answer as for everybody");
  assert.equal((await kit.standing(person)).links, 0, "and no new link");

  assert.deepEqual(await kit.auditsAbout(person), [
    { actor: superadmin.id, action: "user.access_changed", metadata: { active: false, role: "municipal_admin", municipality: "Luna" } },
  ]);
});

test("an SOS that this person had taken is open again; one that is closed or taken by somebody else stays", { skip }, async () => {
  const superadmin = await kit.createAccount("superadmin");
  const [person, colleague] = [await kit.createAccount("admin"), await kit.createAccount("admin")];
  const sos: { id: number; by: Account; status: string }[] = [];
  for (const [by, status] of [[person, "reviewing"], [person, "resolved"], [colleague, "reviewing"]] as const) {
    // One driver can have only one open SOS.
    const driver = await kit.createAccount("driver");
    const { rows: [row] } = await kit.db.execute<{ id: number }>(kit.sql`
      insert into incident_reports (reporter_id, type, severity, status, acknowledged_by, acknowledged_at)
      values (${driver.id}, 'sos', 'critical', ${status}, ${by.id}, now()) returning id`);
    sos.push({ id: row!.id, by, status });
  }
  const ids = kit.sql.join(sos.map(({ id }) => kit.sql`${id}`), kit.sql`, `);
  const now = async () => (await kit.db.execute<{ status: string; by: string | null; known: boolean }>(kit.sql`
    select status, acknowledged_by as by, acknowledged_at is not null as known from incident_reports where id in (${ids}) order by id`)).rows;
  try {
    assert.equal((await switchTo(superadmin, person.id, false)).status, 200);
    const after = [
      { status: "open", by: null, known: false },
      { status: "resolved", by: person.id, known: true },
      { status: "reviewing", by: colleague.id, known: true },
    ];
    assert.deepEqual(await now(), after);
    assert.deepEqual((await kit.auditsAbout(person)).map((line) => line.metadata), [
      { active: false, role: "admin", municipality: null, sosOpenAgain: [sos[0]!.id] },
    ]);
    await switchTo(superadmin, person.id, true);
    assert.deepEqual(await now(), after, "switching on takes nothing back");
  } finally {
    await kit.db.execute(kit.sql`delete from incident_reports where id in (${ids})`);
  }
});

test("switched on again: the person signs in with the old password, and nothing from before works", { skip }, async () => {
  const superadmin = await kit.createAccount("superadmin");
  const person = await kit.createAccount("admin");
  await switchTo(superadmin, person.id, false);
  // A sign-in and a request for a link that were under way at that moment.
  const session = await kit.startSession(person);
  const link = await kit.createLink(person);

  const on = await switchTo(superadmin, person.id, true);
  assert.deepEqual([on.status, on.json], [200, { user: { id: person.id, isActive: true } }]);
  assert.equal((await kit.renewSession(session)).status, 401);
  assert.equal((await kit.setPassword(link, "a new long password")).status, 400);
  assert.equal((await kit.logIn(person)).status, 200);
  assert.equal((await kit.call("GET", "/auth/profile", person)).status, 200);

  assert.deepEqual((await kit.auditsAbout(person)).map((line) => line.metadata), [
    { active: false, role: "admin", municipality: null },
    { active: true, role: "admin", municipality: null },
  ]);
});

test("the same again changes nothing: nobody is signed out and the audit log gets no line", { skip }, async () => {
  const superadmin = await kit.createAccount("superadmin");
  const person = await kit.createAccount("admin");
  await kit.startSession(person);
  const on = await switchTo(superadmin, person.id, true);
  assert.deepEqual([on.status, on.json], [200, { user: { id: person.id, isActive: true } }]);
  assert.equal((await kit.standing(person)).sessions, 1);
  assert.deepEqual(await kit.auditsAbout(person), []);

  await switchTo(superadmin, person.id, false);
  assert.deepEqual((await switchTo(superadmin, person.id, false)).json, { user: { id: person.id, isActive: false } });
  assert.equal((await kit.auditsAbout(person)).length, 1);
});

test("two superadmins press at the same moment: one change, one line in the audit log", { skip }, async () => {
  const person = await kit.createAccount("admin");
  const superadmins = [await kit.createAccount("superadmin"), await kit.createAccount("superadmin")];
  const answers = await Promise.all(superadmins.map((superadmin) => switchTo(superadmin, person.id, false)));
  assert.deepEqual(answers.map((a) => a.status), [200, 200]);
  assert.equal((await kit.auditsAbout(person)).length, 1);
});

test("no other account can be switched here, also not the own one", { skip }, async () => {
  const superadmin = await kit.createAccount("superadmin");
  const others = [superadmin];
  for (const role of ["superadmin", "developer", "passenger", "driver_applicant", "driver"]) others.push(await kit.createAccount(role));
  for (const other of others) {
    const { status, json } = await switchTo(superadmin, other.id, false);
    assert.deepEqual([status, json.code, typeof json.error], [409, "ACCOUNT_NOT_OFFICE", "string"], other.role);
    assert.equal((await kit.standing(other)).active, true, other.role);
    assert.deepEqual(await kit.auditsAbout(other), []);
  }
});

test("a deleted account stays off", { skip }, async () => {
  const superadmin = await kit.createAccount("superadmin");
  const deleted = await kit.createAccount("admin");
  await kit.db.execute(kit.sql`update users set is_active = false, deleted_at = now(), password_hash = null where id = ${deleted.id}`);
  for (const active of [true, false]) {
    const { status, json } = await switchTo(superadmin, deleted.id, active);
    assert.deepEqual([status, json.code, typeof json.error], [409, "ACCOUNT_DELETED", "string"]);
  }
  assert.equal((await kit.standing(deleted)).active, false);
  assert.deepEqual(await kit.auditsAbout(deleted), []);
});

test("the list of accounts can be asked for one role, and an admin never gets superadmins", { skip }, async () => {
  const [superadmin, admin, person] = [await kit.createAccount("superadmin"), await kit.createAccount("admin"), await kit.createAccount("municipal_admin")];
  const roles = async (actor: Account, query: string) => {
    const { status, json } = await kit.call("GET", `/auth/users?limit=100${query}`, actor);
    assert.equal(status, 200);
    return new Set(json.users.map((one: Account) => one.role));
  };
  const towns = await kit.call("GET", "/auth/users?role=municipal_admin&limit=100", admin);
  assert.ok(towns.json.users.some((one: Account) => one.id === person.id));
  assert.deepEqual(await roles(admin, "&role=municipal_admin"), new Set(["municipal_admin"]));
  assert.deepEqual(await roles(superadmin, "&role=superadmin"), new Set(["superadmin"]));
  assert.deepEqual(await roles(admin, "&role=superadmin"), new Set());
  assert.equal((await kit.call("GET", "/auth/users?role=captain", admin)).status, 400);
});

test("an unknown account is 404; anything but on or off for an account is 400", { skip }, async () => {
  const superadmin = await kit.createAccount("superadmin");
  const person = await kit.createAccount("admin");
  assert.equal((await switchTo(superadmin, randomUUID(), false)).status, 404);
  assert.equal((await switchTo(superadmin, "12", false)).status, 400);
  for (const active of ["false", 0, null, undefined]) assert.equal((await switchTo(superadmin, person.id, active)).status, 400, String(active));
  assert.equal((await kit.call("PATCH", `/admin/users/${person.id}/access`, superadmin, { active: false, role: "superadmin" })).status, 400);
  assert.equal((await kit.call("PATCH", `/admin/users/${person.id}/access`, superadmin)).status, 400, "no body");
  assert.deepEqual([(await kit.standing(person)).active, await kit.auditsAbout(person)], [true, []]);
});

test("a session that is being renewed at the same moment holds nothing up and does not come back", { skip }, async () => {
  const superadmin = await kit.createAccount("superadmin");
  const person = await kit.createAccount("admin");
  let off: Promise<Answer> | undefined;
  // The renewal has its session locked while the switch-off comes in.
  const renewed = await kit.tokens.rotateRefreshToken(await kit.startSession(person), async () => {
    off = switchTo(superadmin, person.id, false);
    await new Promise((resolve) => setTimeout(resolve, 300));
    return { ...person, isActive: true };
  });
  assert.equal((await off)?.status, 200);
  assert.equal((await kit.renewSession(renewed.refreshToken)).status, 401);
  await switchTo(superadmin, person.id, true);
  assert.equal((await kit.renewSession(renewed.refreshToken)).status, 401, "also not when the account is on again");
});
