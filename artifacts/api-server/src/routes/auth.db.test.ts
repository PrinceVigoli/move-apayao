import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test, type TestContext } from "node:test";
import { accountTestSkip as skip, createAccountKit, PASSWORD, type Account, type AccountKit, type Answer } from "../lib/account-test-kit";

/** New passwords over HTTP: by the link in an e-mail and while signed in. Needs TEST_DATABASE_URL. */
let kit: AccountKit;

before(async () => {
  if (!skip) kit = await createAccountKit();
});
after(async () => {
  if (!skip) await kit.close();
});

const OFFICE = ["admin", "superadmin", "municipal_admin", "developer"];
const TOO_SHORT = "Use at least 12 characters for an office account.";
const INVALID = "This reset link is invalid or has expired";
const chars = (n: number) => "k".repeat(n);

/** The admin page has this address during the test; undefined: the server does not know it. */
const withAdminSite = (t: TestContext, domain: string | undefined) => {
  const own = process.env.DASHBOARD_DOMAIN;
  const set = (value: string | undefined) => {
    if (value === undefined) delete process.env.DASHBOARD_DOMAIN;
    else process.env.DASHBOARD_DOMAIN = value;
  };
  t.after(() => set(own));
  set(domain);
};

test("an office account needs 12 characters, and its link still works after a shorter password", { skip }, async (t) => {
  withAdminSite(t, "admin.example.test");
  for (const role of OFFICE) {
    const person = await kit.createAccount(role);
    await kit.startSession(person);
    const link = await kit.createLink(person);
    const refused = await kit.setPassword(link, chars(11));
    assert.deepEqual([refused.status, refused.json], [400, { error: TOO_SHORT }], role);
    assert.deepEqual(await kit.standing(person), { active: true, sessions: 1, links: 1, phones: 0 }, `${role}: nothing has changed`);

    const done = await kit.setPassword(link, chars(12));
    assert.deepEqual([done.status, done.json], [200, {
      message: "Your password has been changed. You can now sign in on the admin page.",
      officeSignInUrl: "https://admin.example.test/login",
    }], role);
    assert.deepEqual(await kit.standing(person), { active: true, sessions: 0, links: 0, phones: 0 }, `${role}: signed out everywhere`);
  }
});

test("without an address of the admin page the answer still says where to sign in", { skip }, async (t) => {
  withAdminSite(t, undefined);
  const { status, json } = await kit.setPassword(await kit.createLink(await kit.createAccount("admin")), chars(12));
  assert.deepEqual([status, json], [200, { message: "Your password has been changed. You can now sign in on the admin page.", officeSignInUrl: null }]);
});

test("for passengers and drivers 8 characters are enough, and they are sent back to their app", { skip }, async (t) => {
  withAdminSite(t, "admin.example.test");
  for (const role of ["passenger", "driver_applicant", "driver"]) {
    const { status, json } = await kit.setPassword(await kit.createLink(await kit.createAccount(role)), chars(8));
    assert.deepEqual([status, json], [200, {
      message: "Your password has been changed. You can now return to the passenger or driver app and sign in.",
      officeSignInUrl: null,
    }], role);
  }
});

test("without a link that works nobody learns that it is an office account", { skip }, async () => {
  const person = await kit.createAccount("admin");
  const used = await kit.createLink(person);
  assert.equal((await kit.setPassword(used, chars(12))).status, 200);
  const links = { "never made": randomUUID(), "used before": used, "too old": await kit.createLink(person, -1) };
  for (const [name, link] of Object.entries(links)) {
    for (const length of [11, 12]) {
      const { status, json } = await kit.setPassword(link, chars(length));
      assert.deepEqual([status, json], [400, { error: INVALID }], `${name}, ${length} characters`);
    }
    assert.deepEqual((await kit.setPassword(link, chars(7))).json, { error: "Password must be at least 8 characters" }, name);
  }
});

test("one link used twice at the same moment sets one password", { skip }, async () => {
  const person = await kit.createAccount("admin");
  const link = await kit.createLink(person);
  const passwords = ["the first new password", "the second new password"];
  const answers = await Promise.all(passwords.map((password) => kit.setPassword(link, password)));
  assert.deepEqual(answers.map((a) => a.status).sort(), [200, 400]);
  for (const [i, answer] of answers.entries()) {
    assert.equal((await kit.logIn(person, passwords[i])).status, answer.status === 200 ? 200 : 401, "only the one that was said to work");
  }
});

test("a link of an account that is switched off sets no password", { skip }, async () => {
  const person = await kit.createAccount("admin");
  const link = await kit.createLink(person);
  await kit.db.execute(kit.sql`update users set is_active = false where id = ${person.id}`);
  assert.deepEqual((await kit.setPassword(link, chars(12))).json, { error: INVALID });
  assert.deepEqual((await kit.setPassword(link, chars(11))).json, { error: INVALID });
  await kit.db.execute(kit.sql`update users set is_active = true where id = ${person.id}`);
  assert.equal((await kit.logIn(person)).status, 200, "the old password is still the right one");
});

test("a link that is used while the account is being switched off: both get an answer, and the account is off", { skip }, async () => {
  const superadmin = await kit.createAccount("superadmin");
  const person = await kit.createAccount("admin");
  const link = await kit.createLink(person);
  // Both come while a third change holds the account, so they really meet.
  let both: Promise<Answer>[] = [];
  await kit.db.transaction(async (tx) => {
    await tx.execute(kit.sql`select id from users where id = ${person.id} for no key update`);
    both = [kit.setPassword(link, chars(12)), kit.call("PATCH", `/admin/users/${person.id}/access`, superadmin, { active: false })];
    // Time for the new password to be hashed.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  });
  const [password, off] = await Promise.all(both);
  assert.equal(off!.status, 200);
  assert.ok([200, 400].includes(password!.status), String(password!.status));
  assert.deepEqual(await kit.standing(person), { active: false, sessions: 0, links: 0, phones: 0 });
});

test("changing the password while signed in: 12 characters for an office account, 8 for the others", { skip }, async () => {
  const change = (user: Account, newPassword: string) =>
    kit.call("POST", "/auth/change-password", user, { currentPassword: PASSWORD, newPassword });
  for (const role of OFFICE) {
    const person = await kit.createAccount(role);
    await kit.startSession(person);
    const refused = await change(person, chars(11));
    assert.deepEqual([refused.status, refused.json], [400, { error: TOO_SHORT }], role);
    assert.equal((await kit.standing(person)).sessions, 1, `${role}: still signed in`);
  }
  const admin = await kit.createAccount("admin");
  assert.equal((await change(admin, chars(12))).status, 200);
  assert.equal((await kit.logIn(admin, chars(12))).status, 200);
  assert.equal((await change(await kit.createAccount("driver"), chars(8))).status, 200);
});
