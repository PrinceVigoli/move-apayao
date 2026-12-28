import assert from "node:assert/strict";
import test, { mock } from "node:test";
import nodemailer from "nodemailer";
import { sendDriverApplicationDecisionEmail, sendOfficeEmail } from "./mailer";

/** The mail server: what it was told about waiting, what it got, and the answer it gives. */
const mails: { to: string; subject: string; text: string }[] = [];
let account: Record<string, unknown> = {};
let refusal: Error | null = null;
mock.method(nodemailer, "createTransport", (options: typeof account) => {
  account = options;
  return { sendMail: async (mail: (typeof mails)[number]) => { if (refusal) throw refusal; mails.push(mail); } };
});
const SMTP = { SMTP_HOST: "smtp.test", SMTP_USER: "office", SMTP_PASS: "made-up", SMTP_FROM: "MOVE Apayao <office@example.test>" };

test("without a mail account an e-mail to the office is an error, never a silent nothing", async () => {
  for (const name of Object.keys(SMTP)) delete process.env[name];
  // The module looks for the account once, so this test takes a copy of its own.
  const { sendOfficeEmail: send, isMailConfigured } = await import("./mailer?without-account" as "./mailer");
  assert.equal(isMailConfigured(), false);
  await assert.rejects(send("ana@example.test", { subject: "SOS", text: "SOS", html: "<p>SOS</p>" }), /not configured/);
  Object.assign(process.env, SMTP);
});

test("an e-mail to the office goes out as important, and a refusal of the mail server reaches the caller", async () => {
  const email = { subject: "SOS from a driver, 6:05 PM", text: "SOS from a driver", html: "<h2>SOS from a driver</h2>" };
  await sendOfficeEmail("ana@example.test", email);
  assert.deepEqual(mails.pop(), { from: SMTP.SMTP_FROM, to: "ana@example.test", ...email, priority: "high" });

  refusal = Object.assign(new Error("550 unknown"), { code: "EENVELOPE" });
  await assert.rejects(sendOfficeEmail("ana@example.test", email), { code: "EENVELOPE" });
  refusal = null;
});

test("a mail server that hangs is given up within half a minute", () => {
  const { connectionTimeout, greetingTimeout, socketTimeout } = account;
  assert.deepEqual({ connectionTimeout, greetingTimeout, socketTimeout }, { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000 });
});

test("the e-mail after an approval names the driver's own app; the other two name none", async () => {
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
