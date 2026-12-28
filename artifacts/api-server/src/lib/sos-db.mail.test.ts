import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import nodemailer from "nodemailer";
import { db } from "@workspace/db";
import { logger } from "./logger";
import { notifyStaffOfSos } from "./sos-db";

/** Telling the office about an SOS, without a database and without a mail server: both are played here. */

const DRIVER = "d-wilma";
const NOTICE = { driverId: DRIVER, driverName: "Wilma Accad", plate: "ABC 123", municipality: "Luna", raisedAt: new Date("2026-12-28T10:05:00Z") };
const STAFF = [
  { id: "u-ana", role: "admin", municipality: null, email: "ana@example.test" },
  { id: "u-ben", role: "superadmin", municipality: null, email: "ben@example.test" },
  { id: "u-cora", role: "municipal_admin", municipality: "Luna", email: "cora@example.test" },
  { id: "u-dan", role: "municipal_admin", municipality: "Pudtol", email: "dan@example.test" },
];
const TOLD = ["u-ana", "u-ben", "u-cora"];
const MAILED = ["ana@example.test", "ben@example.test", "cora@example.test"];
const never = () => new Promise<never>(() => {});
const soon = () => new Promise((resolve) => setTimeout(resolve, 20));

type Mail = { to: string; subject: string; text: string; html: string };
let mailServer: (mail: Mail) => Promise<unknown> = async () => {};
const mails: Mail[] = [];
Object.assign(process.env, { SMTP_HOST: "smtp.test", SMTP_USER: "office", SMTP_PASS: "made-up", DASHBOARD_DOMAIN: "admin.example.com" });
nodemailer.createTransport = (() => ({ sendMail: (mail: Mail) => { mails.push(mail); return mailServer(mail); } })) as never;

/** The office of one test: who was looked up for a push, what was written down, what was logged. */
function office(t: TestContext, play: { status?: string; pushes?: () => Promise<unknown>; broken?: RegExp } = {}) {
  const got = { pushed: [] as unknown[], audits: [] as unknown[][], logs: [] as unknown[][], waits: [] as number[] };
  mails.length = 0;
  mailServer = async () => {};
  t.mock.method(logger, "warn", (...line: unknown[]) => { got.logs.push(line); });
  t.mock.method((db as unknown as { $client: { query: () => unknown } }).$client, "query", async ({ text }: { text: string }, params: unknown[]) => {
    if (play.broken?.test(text)) throw new Error("the database is away");
    if (/^insert into "audit_logs"/.test(text)) got.audits.push(params);
    if (/from "users"/.test(text)) return { rows: STAFF.map(({ id, role, municipality, email }) => [id, role, municipality, email]) };
    if (/from "incident_reports"/.test(text)) return { rows: [[play.status ?? "open"]] };
    if (/from "device_push_tokens"/.test(text)) {
      got.pushed.push(params[0]);
      await play.pushes?.();
    }
    return { rows: [] };
  });
  return { ...got, tell: () => notifyStaffOfSos(12, NOTICE, async (ms) => { got.waits.push(ms); }) };
}

/** The row of the audit log as the reader sees it. */
function audit(params: unknown[]) {
  const metadata = params.find((value) => typeof value === "string" && value.startsWith("{")) as string;
  return { people: params.filter((value) => value === DRIVER).length, action: params.find((value) => String(value).startsWith("sos.")), ...JSON.parse(metadata) };
}

test("the province and the driver's town get the push and the e-mail, another town gets neither", async (t) => {
  const o = office(t);
  await o.tell();
  assert.deepEqual(o.pushed, TOLD);
  assert.deepEqual(mails.map((mail) => mail.to), MAILED);
  assert.deepEqual(o.audits.map(audit), [{ people: 2, action: "sos.emailed", incidentId: 12, sent: 3, failed: 0 }]);
  assert.deepEqual([o.logs, o.waits], [[], []]);
});

test("the e-mail leads to this SOS and names neither the driver nor the plate nor the town", async (t) => {
  await office(t).tell();
  for (const { subject, text, html } of mails) {
    assert.equal(subject, "SOS from a driver, 6:05 PM");
    assert.ok(text.includes("https://admin.example.com/sos/12\n") && html.includes('href="https://admin.example.com/sos/12"'));
    assert.doesNotMatch(subject + text + html, /Wilma|Accad|ABC|Luna/);
  }
});

test("one refused address: the others have their e-mail, it gets one more try, and no log names it", async (t) => {
  const o = office(t);
  mailServer = async ({ to }) => {
    if (to.startsWith("ben")) throw Object.assign(new Error("550 <ben@example.test> unknown"), { code: "EENVELOPE", rejected: [to] });
  };
  await o.tell();
  assert.deepEqual(mails.map((mail) => mail.to), [...MAILED, "ben@example.test"]);
  assert.deepEqual(o.waits, [30_000]);
  assert.deepEqual(o.audits.map(audit), [{ people: 2, action: "sos.emailed", incidentId: 12, sent: 2, failed: 1 }]);
  assert.equal(o.logs.length, 1);
  const { message, ...line } = { message: o.logs[0]![1], ...(o.logs[0]![0] as object) };
  assert.deepEqual(line, { sosId: 12, sent: 2, failed: 1, codes: ["EENVELOPE", "EENVELOPE"] });
  assert.doesNotMatch(String(message), /@/);
});

test("an SOS that is closed by then is not sent again; one that somebody has taken still is", async (t) => {
  for (const [status, tries] of [["resolved", 1], ["reviewing", 2]] as const) {
    const o = office(t, { status });
    mailServer = async () => { throw new Error("no answer"); };
    await o.tell();
    assert.equal(mails.length, tries * MAILED.length, status);
    assert.equal(audit(o.audits[0]!).failed, 3);
    t.mock.restoreAll();
  }
});

test("push and e-mail do not wait for each other", async (t) => {
  const slowPush = office(t, { pushes: never });
  void slowPush.tell();
  await soon();
  assert.deepEqual([mails.length, slowPush.audits.length], [3, 1]);
  t.mock.restoreAll();

  const slowMail = office(t);
  mailServer = never;
  void slowMail.tell();
  await soon();
  assert.deepEqual([mails.length, slowMail.pushed], [3, TOLD]);
});

test("nothing throws when the database is away, before or after the e-mails", async (t) => {
  for (const [broken, sent] of [[/from "users"/, 0], [/device_push_tokens/, 3], [/audit_logs/, 3]] as const) {
    const o = office(t, { broken });
    await o.tell();
    assert.equal(mails.length, sent, String(broken));
    t.mock.restoreAll();
  }
});
