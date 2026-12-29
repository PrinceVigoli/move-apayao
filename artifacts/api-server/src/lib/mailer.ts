import { randomUUID } from "node:crypto";
import nodemailer, { type SendMailOptions, type Transporter } from "nodemailer";
import { signInText } from "./app-variant";
import { logger } from "./logger";
import { mailAllowance, officeLinksPerDay, ordinaryEmailsPerDay } from "./mail-allowance";
import type { OfficeEmail } from "./sos-email";

/**
 * Outbound email: the link for a new password, the decision about a driver's
 * application, the receipt of a trip, and to the admins an SOS from a driver
 * (lib/sos-email.ts).
 *
 * Configuration (api-server/.env.local):
 *   SMTP_HOST=smtp.gmail.com
 *   SMTP_PORT=587
 *   SMTP_USER=you@example.com
 *   SMTP_PASS=your-app-password        <- Gmail requires an App Password
 *   SMTP_FROM="MOVE Apayao <no-reply@example.com>"
 *   SMTP_DAILY_LIMIT=300               <- what the mail account can send in a day
 *
 * If SMTP is not configured in local development, reset requests are accepted
 * but no message is delivered. Reset URLs contain bearer secrets and must
 * never be written to logs. Production configuration validation requires SMTP.
 */

/** A mail server that does not answer is given up: the second try of an SOS email and the admin's test wait for it. */
const TIMEOUTS = { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000 };

let _transport: Transporter | null = null;
let _checked = false;

function getTransport(): Transporter | null {
  if (_checked) return _transport;
  _checked = true;

  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;

  if (!host || !user || !pass) {
    logger.warn("SMTP not configured - no email will be delivered");
    return null;
  }

  const port = Number(process.env.SMTP_PORT ?? 587);
  _transport = nodemailer.createTransport({
    host,
    port,
    secure: port === 465, // 465 is implicit TLS; 587 upgrades via STARTTLS
    auth: { user, pass },
    ...TIMEOUTS,
  });
  return _transport;
}

export function isMailConfigured(): boolean {
  return getTransport() !== null;
}

/** What may be logged of a failed email: the answer of a mail server repeats the address. */
export function mailErrorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" ? code : "unknown";
}

let _day: ReturnType<typeof mailAllowance> | null = null;
const emailsOfTheDay = () => (_day ??= mailAllowance(ordinaryEmailsPerDay(process.env.SMTP_DAILY_LIMIT)));
let _links: ReturnType<typeof mailAllowance> | null = null;
const officeLinksOfTheDay = () => (_links ??= mailAllowance(officeLinksPerDay(process.env.SMTP_DAILY_LIMIT)));

/**
 * Every email that is not about an SOS goes out through here. When the
 * ordinary emails of the day are used up it throws, as if the mail server had
 * refused; a link for an `office` account has some more. A try that the mail
 * server refuses is counted too.
 */
async function sendOrdinaryEmail(transport: Transporter, mail: SendMailOptions, { office = false } = {}): Promise<void> {
  const now = Date.now();
  if (!emailsOfTheDay().mayGoOut(now) && !(office && officeLinksOfTheDay().mayGoOut(now))) {
    logger.error("An email was not sent: the last emails of the day are kept for an SOS (SMTP_DAILY_LIMIT)");
    throw new Error("The last emails of the day are kept for an SOS");
  }
  await transport.sendMail(mail);
}

/** `office`: the link is for an account that signs in on the admin page. */
export async function sendPasswordResetEmail(to: string, resetUrl: string, options: { office?: boolean } = {}): Promise<void> {
  const transport = getTransport();

  if (!transport) {
    logger.warn({ to }, "SMTP not configured - password reset email not delivered");
    return;
  }

  const from = process.env.SMTP_FROM ?? process.env.SMTP_USER!;

  await sendOrdinaryEmail(transport, {
    from,
    to,
    subject: "Reset your MOVE Apayao password",
    text: [
      "We received a request to reset your MOVE Apayao password.",
      "",
      "Open this link to choose a new password:",
      resetUrl,
      "",
      "The link works for 1 hour and only once. If you asked more than once, only the newest email works.",
      "If you did not request this, you can ignore this email — your password will not change.",
    ].join("\n"),
    html: `
      <div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;max-width:520px;color:#12241b">
        <h2 style="margin:0 0 16px;font-size:20px">Reset your password</h2>
        <p style="margin:0 0 16px;line-height:1.6">
          We received a request to reset your MOVE Apayao password.
        </p>
        <p style="margin:0 0 24px">
          <a href="${resetUrl}"
             style="display:inline-block;background:#d93a10;color:#fff;text-decoration:none;
                    padding:12px 22px;border-radius:8px;font-weight:600">
            Choose a new password
          </a>
        </p>
        <p style="margin:0 0 8px;font-size:13px;color:#5b6b63;line-height:1.6">
          The link works for 1 hour and only once. If you asked more than once, only the newest email works.
        </p>
        <p style="margin:0;font-size:13px;color:#5b6b63;line-height:1.6">
          If you did not request this, you can ignore this email — your password will not change.
        </p>
      </div>
    `,
  }, options);
}

/**
 * Part 20: a trip or reservation receipt, with the PDF attached. `to` is
 * always the signed-in account's own address (read from the account, never
 * from a request). Throws if there is no transport or the send fails; the
 * route checks `isMailConfigured()` first and answers 503.
 */
export async function sendTripReceiptEmail(
  to: string,
  receipt: { number: string; summary: string; filename: string; pdf: Buffer },
): Promise<void> {
  const transport = getTransport();
  if (!transport) throw new Error("SMTP not configured");
  await sendOrdinaryEmail(transport, {
    from: process.env.SMTP_FROM ?? process.env.SMTP_USER!,
    to,
    subject: `Your MOVE Apayao trip receipt ${receipt.number}`,
    text: [
      `Your trip receipt ${receipt.number} is attached as a PDF.`,
      receipt.summary,
      "This is a trip receipt from MOVE Apayao, not an official receipt. Fare paid in cash to the driver.",
    ].join("\n\n"),
    attachments: [{ filename: receipt.filename, content: receipt.pdf, contentType: "application/pdf" }],
  });
}

/**
 * An email to one admin about an SOS, or the test of it. Marked as important,
 * the test too, so that both take the same way. Each has a number of its own:
 * without it Gmail puts mails with the same subject behind each other, and a
 * second SOS could be overlooked. Never held back by the count of the day, but
 * counted: after many of them the ordinary emails stop earlier.
 * Throws without a mail account and when the mail server refuses.
 */
export async function sendOfficeEmail(to: string, email: OfficeEmail): Promise<void> {
  const transport = getTransport();
  if (!transport) throw new Error("SMTP not configured");
  emailsOfTheDay().wentOut(Date.now());
  await transport.sendMail({
    from: process.env.SMTP_FROM ?? process.env.SMTP_USER!,
    to,
    ...email,
    priority: "high",
    headers: { "X-Entity-Ref-ID": randomUUID() },
  });
}

export async function sendDriverApplicationDecisionEmail(
  to: string,
  status: "approved" | "rejected" | "revoked",
  serviceClass: string,
  reason?: string,
): Promise<void> {
  const transport = getTransport();
  if (!transport) {
    logger.warn({ to, status }, "SMTP not configured — driver decision email not sent");
    return;
  }
  const approved = status === "approved";
  const subject = approved
    ? "Your MOVE Apayao driver application was approved"
    : status === "rejected"
      ? "Update on your MOVE Apayao driver application"
      : "Your MOVE Apayao driver access was revoked";
  const detail = reason ? `Reason: ${reason}` : "";
  await sendOrdinaryEmail(transport, {
    from: process.env.SMTP_FROM ?? process.env.SMTP_USER!,
    to,
    subject,
    text: [
      approved
        ? `Your application was approved. ${signInText(serviceClass)}`
        : "An administrator updated your driver application or access.",
      detail,
      "If you need help, contact the MOVE Apayao operations team.",
    ]
      .filter(Boolean)
      .join("\n\n"),
  });
}
