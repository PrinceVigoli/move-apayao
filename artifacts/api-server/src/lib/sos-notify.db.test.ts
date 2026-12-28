import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import nodemailer from "nodemailer";
import { callerAddress } from "./ejeep-test-kit";
import { pause, watchPushes } from "./push-test-kit";

/**
 * How the office learns of a new SOS, against a real Postgres with PostGIS
 * and the migrated schema (0036). Skipped unless TEST_DATABASE_URL points at
 * a disposable database. The mail server and Expo are played here: nothing
 * leaves the computer. Every test removes the rows it created.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

type Mail = { to: string; subject: string; text: string; html: string };

const mails: Mail[] = [];
let mailServer: (mail: Mail) => Promise<unknown>;

async function until(what: string, done: () => boolean | Promise<boolean>) {
  for (const end = Date.now() + 5_000; !(await done()); await pause(20)) assert.ok(Date.now() < end, `waited for ${what}`);
}

/** A driver of Luna, and an office with one admin of each kind: the province, Luna, Pudtol, and one who has left. */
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
  // The mailer reads these once, before its first email.
  Object.assign(process.env, { SMTP_HOST: "smtp.test", SMTP_USER: "office", SMTP_PASS: "made-up", DASHBOARD_DOMAIN: "admin.example.com" });
  nodemailer.createTransport = (() => ({ sendMail: (mail: Mail) => { mails.push(mail); return mailServer(mail); } })) as never;
  mails.length = 0;
  mailServer = async () => {};

  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");
  const { default: app } = await import("../app");

  const ids: string[] = [];
  const account = async (role: string, municipality: string | null = null, active = true) => {
    const email = `sos-mail-${randomUUID()}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(sql`
      insert into users (email, role, municipality, full_name, is_active)
      values (${email}, ${role}, ${municipality}, 'Wilma Accad', ${active}) returning id`);
    ids.push(user!.id);
    return { id: user!.id, email, token: await signAccessToken({ sub: user!.id, email, role }) };
  };
  const driver = await account("driver");
  await db.execute(sql`
    insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number, plate_number)
    values (${driver.id}, 'e-trike', 'etrike', 'approved', 'Luna', 'LIC', 'ABC 123')`);
  const admin = await account("admin");
  const lunaAdmin = await account("municipal_admin", "Luna");
  const others = [await account("municipal_admin", "Pudtol"), await account("admin", null, false)];

  app.set("trust proxy", 1);
  const server = app.listen(0);
  const post = (path: string) =>
    fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/drivers/me/sos${path}`, {
      method: "POST",
      headers: { ...callerAddress, authorization: `Bearer ${driver.token}`, "content-type": "application/json" },
      body: JSON.stringify(path ? {} : { sosRequestId: randomUUID() }),
      signal: AbortSignal.timeout(5_000),
    });

  const raised: number[] = [];
  return {
    driver, admin, lunaAdmin, others,
    raise: async () => {
      const res = await post("");
      assert.equal(res.status, 201);
      const { sos } = (await res.json()) as { sos: { id: number } };
      raised.push(sos.id);
      return sos.id;
    },
    cancel: async (id: number) => assert.equal((await post(`/${id}/cancel`)).status, 200),
    /** As if the server had stopped before the office was told. */
    forget: () => db.execute(sql`delete from audit_logs where action = 'sos.emailed' and target_user_id = ${driver.id}`),
    /** As if the SOS had come this many minutes ago. */
    older: (id: number, minutes: number) => db.execute(sql`update incident_reports set created_at = now() - make_interval(mins => ${minutes}) where id = ${id}`),
    /** Who of this office got an email about an SOS of this driver. The database may hold more admins, and the SOS of another test. */
    mailed: () =>
      mails
        .filter(({ text }) => raised.some((id) => text.includes(`/sos/${id}\n`)))
        .map(({ to }) => to)
        .filter((to) => [admin, lunaAdmin, ...others].some(({ email }) => email === to))
        .sort(),
    /** The audit rows about the emails, oldest first. */
    emailed: async () => (await db.execute<{ actor: string; metadata: { incidentId: number; sent: number; failed: number } }>(sql`
      select actor_user_id as actor, metadata from audit_logs where action = 'sos.emailed' and target_user_id = ${driver.id} order by id`)).rows,
    cleanup: async () => {
      server.close();
      const list = sql.join(ids.map((id) => sql`${id}`), sql`, `);
      await db.execute(sql`delete from incident_reports where reporter_id in (${list})`);
      await db.execute(sql`delete from audit_logs where actor_user_id in (${list}) or target_user_id in (${list})`);
      await db.execute(sql`delete from driver_profiles where user_id in (${list})`);
      await db.execute(sql`delete from users where id in (${list})`);
    },
  };
}

test("the phone has its answer while the emails are still on their way; push and email go to the same people", { skip }, async () => {
  await withOffice(async (t) => {
    const pushes = await watchPushes();
    try {
      for (const { id } of [t.admin, t.lunaAdmin, ...t.others]) await pushes.phoneOf(id);
      let deliver = () => {};
      const delivered = new Promise<void>((resolve) => { deliver = resolve; });
      mailServer = () => delivered;

      const id = await t.raise();
      await until("the emails", () => t.mailed().length >= 2);
      assert.deepEqual(t.mailed(), [t.admin.email, t.lunaAdmin.email].sort());
      const phones = [t.admin, t.lunaAdmin, ...t.others].map((user) => `ExponentPushToken[${user.id}]`);
      const rang = (await pushes.next(2)).map(({ to }) => to).filter((to) => phones.includes(to));
      assert.deepEqual(new Set(rang), new Set(phones.slice(0, 2)));
      for (const { subject, text, html } of mails.filter(({ to }) => [t.admin.email, t.lunaAdmin.email].includes(to))) {
        assert.match(subject, /^SOS from a driver, \d{1,2}:\d\d [AP]M$/);
        assert.ok(text.includes(`https://admin.example.com/sos/${id}\n`));
        assert.doesNotMatch(text + html, /Wilma|Accad|ABC|Luna/);
      }

      assert.deepEqual(await t.emailed(), [], "nothing is delivered yet");
      deliver();
      await until("the audit row", async () => (await t.emailed()).length > 0);
      const [row] = await t.emailed();
      assert.deepEqual([row!.actor, row!.metadata.incidentId, row!.metadata.failed], [t.driver.id, id, 0]);
      assert.ok(row!.metadata.sent >= 2);
    } finally {
      pushes.stop();
    }
  });
});

test("a driver who presses again and again: every SOS is there, the fourth in ten minutes sends no email", { skip }, async () => {
  await withOffice(async (t) => {
    for (let i = 0; i < 4; i++) await t.cancel(await t.raise());
    await until("three emails to each", async () => (await t.emailed()).length >= 3);
    await pause(200);
    assert.equal((await t.emailed()).length, 3);
    assert.equal(t.mailed().length, 3 * 2);
  });
});

test("after a restart the office is told about the SOS it has not heard of, once, and not about an old or closed one", { skip }, async () => {
  await withOffice(async (t) => {
    const { notifyStaffOfMissedSos } = await import("./sos-db");
    const everybody = [t.admin.email, t.lunaAdmin.email].sort();
    const afterRestart = async () => {
      mails.length = 0;
      await notifyStaffOfMissedSos();
      return t.mailed();
    };
    const id = await t.raise();
    await until("the first emails", async () => (await t.emailed()).length === 1);
    assert.deepEqual(await afterRestart(), [], "they have heard of it");
    await t.forget();
    assert.deepEqual(await afterRestart(), everybody);
    assert.deepEqual(await afterRestart(), [], "once");
    await t.forget();
    await t.older(id, 12 * 60 + 1);
    assert.deepEqual(await afterRestart(), [], "too old");
    await t.older(id, 12 * 60 - 1);
    assert.deepEqual(await afterRestart(), everybody, "the server was away all night");
    await t.forget();
    await t.cancel(id);
    assert.deepEqual(await afterRestart(), [], "closed");
  });
});

test("a refused address gets a second try while the SOS is open, and none when it is closed by then", { skip }, async () => {
  await withOffice(async (t) => {
    const { notifyStaffOfSos } = await import("./sos-db");
    const id = await t.raise();
    await until("the first emails", async () => (await t.emailed()).length === 1);
    mailServer = async ({ to }) => {
      if (to === t.lunaAdmin.email) throw Object.assign(new Error("refused"), { code: "EENVELOPE" });
    };
    const tries = async (meanwhile: () => Promise<unknown>) => {
      mails.length = 0;
      const notice = { driverId: t.driver.id, driverName: null, plate: null, municipality: "Luna", raisedAt: new Date() };
      await notifyStaffOfSos(id, notice, async () => { await meanwhile(); });
      const { metadata } = (await t.emailed()).at(-1)!;
      return [mails.filter(({ to }) => to === t.lunaAdmin.email).length, metadata.failed];
    };
    assert.deepEqual(await tries(async () => {}), [2, 1]);
    assert.deepEqual(await tries(() => t.cancel(id)), [1, 1]);
  });
});
