import assert from "node:assert/strict";
import test from "node:test";
import nodemailer from "nodemailer";
import { sendDriverApplicationDecisionEmail } from "./mailer";

test("the e-mail after an approval names the driver's own app; the other two name none", async (t) => {
  Object.assign(process.env, { SMTP_HOST: "smtp.test", SMTP_USER: "office", SMTP_PASS: "made-up", SMTP_FROM: "MOVE Apayao <office@example.test>" });
  const mails: { to: string; subject: string; text: string }[] = [];
  t.mock.method(nodemailer, "createTransport", () => ({ sendMail: async (mail: (typeof mails)[number]) => { mails.push(mail); } }));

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
