import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { after, before, test, type TestContext } from "node:test";
import nodemailer from "nodemailer";
import { accountTestSkip as skip, createAccountKit, PASSWORD, type Account, type AccountKit, type Answer } from "../lib/account-test-kit";

/** Signing in and new passwords over HTTP: by the link in an email and while signed in. Needs TEST_DATABASE_URL. */
let kit: AccountKit;

/** What the mail server was asked to send. It is played here: nothing leaves the computer. */
const mails: { to: string; text: string }[] = [];
let refusal: string | null = null;

before(async () => {
  if (skip) return;
  // The mailer reads these once, before its first email.
  Object.assign(process.env, { SMTP_HOST: "smtp.test", SMTP_USER: "office", SMTP_PASS: "made-up" });
  nodemailer.createTransport = (() => ({
    sendMail: async (mail: (typeof mails)[number]) => {
      if (refusal) throw Object.assign(new Error("no"), { code: refusal });
      mails.push(mail);
    },
  })) as never;
  kit = await createAccountKit();
});
after(async () => {
  if (!skip) await kit.close();
});

const OFFICE = ["admin", "superadmin", "municipal_admin", "developer"];
const TOO_SHORT = "Use at least 12 characters for an office account.";
const INVALID =
  "This link does not work any more. If you have just set a new password, sign in with it. If not, use the link in the newest email, or ask for a new one where you sign in.";
const chars = (n: number) => "k".repeat(n);

const askForLink = (email: string) => kit.call("POST", "/auth/forgot-password", null, { email });
/** The links made for this account, oldest first: true when it still works. */
const linksOf = async (user: Account) => {
  const { rows } = await kit.db.execute<{ works: boolean }>(
    kit.sql`select used_at is null as works from password_reset_tokens where user_id = ${user.id} order by created_at`,
  );
  return rows.map(({ works }) => works);
};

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

test("an admin signs in by email and by phone, whatever phone number a stranger has stored", { skip }, async () => {
  const signIn = (identifier: string) => kit.call("POST", "/auth/login", null, { identifier, password: PASSWORD });
  const mobile = () => `09${String(randomInt(1e9)).padStart(9, "0")}`;
  const lettersOnly = () => randomUUID().replace(/\d/g, (digit) => "ghijklmnop"[Number(digit)]!);
  const [short, whole] = [String(randomInt(1e5, 1e6)), mobile()];
  // The first two could be stored before a phone number needed 7 digits.
  for (const [stored, name] of [["", "rosa"], [short, `rosa${short}`], [whole, whole]] as const) {
    const stranger = await kit.createAccount("passenger");
    await kit.db.execute(kit.sql`update users set phone = ${stored} where id = ${stranger.id}`);
    const admin = await kit.createAccount("admin");
    const [email, phone] = [`${name}@${lettersOnly()}.example.test`, mobile()];
    await kit.db.execute(kit.sql`update users set email = ${email}, phone = ${phone} where id = ${admin.id}`);
    // Both have the same password, so the answer must also be about the right person.
    for (const typed of [email, email.toUpperCase(), phone, `${phone.slice(0, 4)} ${phone.slice(4, 7)}-${phone.slice(7)}`]) {
      const { status, json } = await signIn(typed);
      assert.deepEqual([status, json.user?.id], [200, admin.id], `${typed} beside the phone "${stored}"`);
    }
  }
  for (const typed of ["-------", short, "rosa"]) {
    const { status, json } = await signIn(typed);
    assert.deepEqual([status, json], [401, { error: "Incorrect email/phone or password" }], typed);
  }
});

test("a phone number without at least 7 digits is refused when somebody registers or changes the profile", { skip }, async () => {
  const email = `account-${randomUUID()}@example.test`;
  const person = await kit.createAccount("passenger");
  for (const phone of ["-------", "2024---"]) {
    for (const { status, json } of [
      await kit.call("POST", "/auth/register", null, { email, password: PASSWORD, fullName: "Test Person", role: "passenger", acceptedTerms: true, phone }),
      await kit.call("PATCH", "/auth/profile", person, { phone }),
    ]) {
      assert.deepEqual([status, json], [400, { error: "Type the whole phone number." }], phone);
    }
  }
  const { rows } = await kit.db.execute(kit.sql`select phone from users where email in (${email}, ${person.email})`);
  assert.deepEqual(rows, [{ phone: null }], "nobody was registered, and the profile is as before");
});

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
  const links = { "never made": randomUUID(), "half of one": "4f1c", "used before": used, "too old": await kit.createLink(person, -1) };
  for (const [name, link] of Object.entries(links)) {
    for (const length of [11, 12]) {
      const { status, json } = await kit.setPassword(link, chars(length));
      assert.deepEqual([status, json], [400, { error: INVALID }], `${name}, ${length} characters`);
    }
    // Half a link is told first: a longer password would not help.
    const tooShort = name === "half of one" ? INVALID : "Password must be at least 8 characters";
    assert.deepEqual((await kit.setPassword(link, chars(7))).json, { error: tooShort }, name);
  }
});

test("a new password of an office account leaves a line in the audit log, one of a passenger or driver does not", { skip }, async () => {
  const change = (user: Account) => kit.call("POST", "/auth/change-password", user, { currentPassword: PASSWORD, newPassword: chars(12) });
  for (const role of [...OFFICE, "passenger", "driver"]) {
    const [byLink, signedIn] = [await kit.createAccount(role), await kit.createAccount(role)];
    await kit.startSession(signedIn);
    assert.equal((await kit.setPassword(await kit.createLink(byLink), chars(12))).status, 200, role);
    assert.equal((await change(signedIn)).status, 200, role);
    assert.equal((await kit.standing(signedIn)).sessions, 0, `${role}: signed out everywhere`);
    const lines = (await Promise.all([byLink, signedIn].map(kit.auditsAbout))).flat();
    const expected = [[byLink, "link"], [signedIn, "signed_in"]] as const;
    assert.deepEqual(lines, OFFICE.includes(role)
      ? expected.map(([person, via]) => ({ actor: person.id, action: "user.password_changed", metadata: { via } }))
      : [], role);
  }
});

test("after three links in an hour no fourth email goes out, and the third link still works", { skip }, async () => {
  const person = await kit.createAccount("admin");
  const unknown = await askForLink(`nobody-${randomUUID()}@example.test`);
  mails.length = 0;
  for (let request = 1; request <= 4; request++) {
    const asked = Date.now();
    const { status, json } = await askForLink(person.email);
    assert.deepEqual([status, json], [200, unknown.json], `request ${request}: nobody learns that the account exists`);
    assert.ok(Date.now() - asked >= 340, `request ${request}: the answer does not come sooner either`);
  }
  assert.deepEqual(await linksOf(person), [false, false, true]);
  assert.deepEqual(mails.map((mail) => mail.to), [person.email, person.email, person.email]);
  const newest = /\?token=([\w-]+)/.exec(mails[2]!.text)![1]!;
  assert.equal((await kit.setPassword(newest, chars(12))).status, 200);

  await kit.db.execute(kit.sql`update password_reset_tokens set created_at = created_at - interval '1 hour' where user_id = ${person.id}`);
  await askForLink(person.email);
  assert.deepEqual(await linksOf(person), [false, false, false, true], "an hour later there is a new one");
});

test("a link whose email never left is not counted, and the one from before works until a newer one has left", { skip }, async (t) => {
  t.after(() => { refusal = null; });
  const person = await kit.createAccount("admin");
  mails.length = 0;
  await askForLink(person.email);
  refusal = "ECONNECTION";
  for (let i = 0; i < 4; i++) await askForLink(person.email);
  assert.deepEqual(await linksOf(person), [true], "the first link, and nothing else");
  refusal = null;
  await askForLink(person.email);
  assert.deepEqual(await linksOf(person), [false, true]);
  refusal = "EENVELOPE";
  for (let i = 0; i < 3; i++) await askForLink(person.email);
  assert.deepEqual(await linksOf(person), [false, true, true], "an address that the mail server refuses is tried three times an hour, too");
});

test("requests for a link that come at the same moment are counted too", { skip }, async () => {
  const person = await kit.createAccount("passenger");
  const answers = await Promise.all(Array.from({ length: 6 }, () => askForLink(person.email)));
  assert.deepEqual(answers.map(({ status }) => status), Array(6).fill(200));
  assert.equal((await linksOf(person)).length, 3);
  assert.equal((await kit.standing(person)).links, 1, "only the newest one works");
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
