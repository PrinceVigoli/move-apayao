import assert from "node:assert/strict";
import test, { mock } from "node:test";
import nodemailer from "nodemailer";
import { logger } from "./logger";
import { sendDriverApplicationDecisionEmail, sendOfficeEmail, sendPasswordResetEmail } from "./mailer";

/** The mail server: what it was told about waiting, what it got, and the answer it gives. */
const mails: { to: string; subject: string; text: string; html?: string; headers?: Record<string, string> }[] = [];
let account: Record<string, unknown> = {};
let refusal: Error | null = null;
mock.method(nodemailer, "createTransport", (options: typeof account) => {
  account = options;
  return { sendMail: async (mail: (typeof mails)[number]) => { if (refusal) throw refusal; mails.push(mail); } };
});
const SMTP = { SMTP_HOST: "smtp.test", SMTP_USER: "office", SMTP_PASS: "made-up", SMTP_FROM: "MOVE Apayao <office@example.test>" };

test("without a mail account an email to the office is an error, never a silent nothing", async () => {
  for (const name of Object.keys(SMTP)) delete process.env[name];
  // The module looks for the account once, so this test takes a copy of its own.
  const { sendOfficeEmail: send, isMailConfigured } = await import("./mailer?without-account" as "./mailer");
  assert.equal(isMailConfigured(), false);
  await assert.rejects(send("ana@example.test", { subject: "SOS", text: "SOS", html: "<p>SOS</p>" }), /not configured/);
  Object.assign(process.env, SMTP);
});

test("an email to the office goes out as important, and a refusal of the mail server reaches the caller", async () => {
  const email = { subject: "SOS from a driver, 6:05 PM", text: "SOS from a driver", html: "<h2>SOS from a driver</h2>" };
  await sendOfficeEmail("ana@example.test", email);
  await sendOfficeEmail("ana@example.test", email);
  const [first, second] = mails.splice(0).map(({ headers, ...mail }) => ({ mail, number: headers!["X-Entity-Ref-ID"] }));
  for (const sent of [first, second]) {
    assert.deepEqual(sent!.mail, { from: SMTP.SMTP_FROM, to: "ana@example.test", ...email, priority: "high" });
    assert.match(sent!.number!, /^[0-9a-f-]{36}$/);
  }
  assert.notEqual(first!.number, second!.number, "Gmail must not put the second one behind the first");

  refusal = Object.assign(new Error("550 unknown"), { code: "EENVELOPE" });
  await assert.rejects(sendOfficeEmail("ana@example.test", email), { code: "EENVELOPE" });
  refusal = null;
});

test("a mail server that hangs is given up within half a minute", () => {
  const { connectionTimeout, greetingTimeout, socketTimeout } = account;
  assert.deepEqual({ connectionTimeout, greetingTimeout, socketTimeout }, { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000 });
});

test("the other emails stop while enough of the day is left for an SOS, those about an SOS never", async (t) => {
  process.env.SMTP_DAILY_LIMIT = "6";
  t.after(() => { delete process.env.SMTP_DAILY_LIMIT; });
  const lines: unknown[][] = [];
  t.mock.method(logger, "error", (...line: unknown[]) => { lines.push(line); });
  // The module counts from its first email on, so this test takes a copy of its own.
  const mailer = await import("./mailer?small-mail-account" as "./mailer");
  const others = [
    () => mailer.sendPasswordResetEmail("ana@example.test", "https://www.example.test/reset-password?token=made-up"),
    () => mailer.sendTripReceiptEmail("ana@example.test", { number: "R-7", summary: "Luna to Flora", filename: "R-7.pdf", pdf: Buffer.from("made-up") }),
    () => mailer.sendDriverApplicationDecisionEmail("ana@example.test", "approved", "etrike"),
  ];
  for (const send of others) await send();
  assert.equal(mails.splice(0).length, 3, "all kinds together");
  assert.deepEqual(lines, []);

  for (const send of others) await assert.rejects(send(), /kept for an SOS/);
  assert.equal(mails.length, 0);
  assert.equal(lines.length, 3, "one line for each email that did not go out");
  assert.doesNotMatch(JSON.stringify(lines), /ana@|made-up/, "neither the address nor the link");

  const email = { subject: "SOS from a driver, 6:05 PM", text: "SOS from a driver", html: "<h2>SOS from a driver</h2>" };
  for (let i = 0; i < 100; i++) await mailer.sendOfficeEmail("rosa@example.test", email);
  assert.equal(mails.splice(0).length, 100);
});

test("when the day is used up an office account still gets its password link: who can't sign in sees no SOS", async (t) => {
  process.env.SMTP_DAILY_LIMIT = "50";
  t.after(() => { delete process.env.SMTP_DAILY_LIMIT; });
  t.mock.method(logger, "error", () => {});
  const mailer = await import("./mailer?office-links" as "./mailer");
  const link = "https://www.example.test/reset-password?token=made-up";
  const count = async (times: number, send: () => Promise<void>) => {
    for (let i = 0; i < times; i++) await send().catch(() => {});
    return mails.splice(0).length;
  };
  assert.equal(await count(30, () => mailer.sendPasswordResetEmail("ana@example.test", link)), 25);
  assert.equal(await count(25, () => mailer.sendPasswordResetEmail("rosa@example.test", link, { office: true })), 5, "a few in a day, so that the rest stays for an SOS");
});

test("many SOS in a day: the other emails stop earlier, so that the last ones stay for an SOS", async (t) => {
  process.env.SMTP_DAILY_LIMIT = "8";
  t.after(() => { delete process.env.SMTP_DAILY_LIMIT; });
  t.mock.method(logger, "error", () => {});
  const mailer = await import("./mailer?many-sos" as "./mailer");
  for (let i = 0; i < 3; i++) await mailer.sendOfficeEmail("rosa@example.test", { subject: "SOS", text: "SOS", html: "<p>SOS</p>" });
  const link = "https://www.example.test/reset-password?token=made-up";
  await mailer.sendPasswordResetEmail("ana@example.test", link);
  await assert.rejects(mailer.sendPasswordResetEmail("ana@example.test", link), /kept for an SOS/);
  assert.equal(mails.splice(0).length, 4);
});

test("the email with the password link says that an older one stops working", async () => {
  const link = "https://www.example.test/reset-password?token=made-up";
  await sendPasswordResetEmail("ana@example.test", link);
  const { to, text, html } = mails.pop()!;
  assert.equal(to, "ana@example.test");
  for (const words of [text, html!]) {
    assert.ok(words.includes(link));
    assert.ok(words.includes("The link works for 1 hour and only once. If you asked more than once, only the newest email works."), words);
  }
});

test("the email after an approval names the driver's own app; the other two name none", async () => {
  const help = "If you need help, contact the MOVE Apayao operations team.";
  for (const [serviceClass, app] of [["ejeep", "the MOVE LGU Driver app"], ["etrike", "the MOVE LGU Driver app"], ["ctrike", "the MOVE C-trike Driver app"], ["", "your MOVE driver app"]]) {
    await sendDriverApplicationDecisionEmail("ana@example.test", "approved", serviceClass!);
    const mail = mails.pop()!;
    assert.deepEqual([mail.to, mail.subject], ["ana@example.test", "Your MOVE Apayao driver application was approved"]);
    assert.equal(mail.text, `Your application was approved. You can now sign in to ${app}.\n\n${help}`);
  }
  for (const status of ["rejected", "revoked"] as const) {
    await sendDriverApplicationDecisionEmail("ana@example.test", status, "ctrike", "The licence has expired.");
    assert.equal(mails.pop()!.text, `An administrator updated your driver application or access.\n\nReason: The licence has expired.\n\n${help}`);
  }
});
