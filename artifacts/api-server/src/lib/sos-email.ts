import { MANILA_TIME_ZONE } from "./manila-time";

/**
 * The emails to the office about an SOS. They go through another company, so
 * they carry only the time and a link: who the driver is, the vehicle, the
 * place and the phone number stand on the admin page, behind the sign-in.
 */

export interface OfficeEmail {
  subject: string;
  text: string;
  html: string;
}

const PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: MANILA_TIME_ZONE,
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** Put together from its parts: some versions of Node write a narrow blank before PM, which not every mail program can show. */
function manilaWords(at: Date): { clock: string; dayAndMonth: string; day: string } {
  const part = Object.fromEntries(PARTS.formatToParts(at).map(({ type, value }) => [type, value]));
  const dayAndMonth = `${part.day} ${part.month}`;
  return { clock: `${part.hour}:${part.minute} ${part.dayPeriod}`, dayAndMonth, day: `${dayAndMonth} ${part.year}` };
}

/** The same words as plain text and as HTML, in the style of the email for a new password (lib/mailer.ts). */
function officeEmail(mail: {
  subject: string;
  heading: string;
  paragraphs: string[];
  button: { label: string; url: string } | null;
  small: string;
}): OfficeEmail {
  const { subject, heading, paragraphs, button, small } = mail;
  return {
    subject,
    text: [heading, ...paragraphs, ...(button ? [`${button.label}:\n${button.url}`] : []), small].join("\n\n"),
    html: `
      <div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;max-width:520px;color:#12241b">
        <h2 style="margin:0 0 16px;font-size:20px">${heading}</h2>${paragraphs.map((words) => `
        <p style="margin:0 0 16px;line-height:1.6">${words}</p>`).join("")}${button ? `
        <p style="margin:8px 0 24px">
          <a href="${button.url}"
             style="display:inline-block;background:#d93a10;color:#fff;text-decoration:none;
                    padding:12px 22px;border-radius:8px;font-weight:600">
            ${button.label}
          </a>
        </p>` : ""}
        <p style="margin:0;font-size:13px;color:#5b6b63;line-height:1.6">${small}</p>
      </div>
    `,
  };
}

/** To every admin who must know, as soon as the SOS is saved, or later when the server was away. */
export function sosEmail({ raisedAt, url }: { raisedAt: Date; url: string | null }, now = new Date()): OfficeEmail {
  const { clock, dayAndMonth, day } = manilaWords(raisedAt);
  return officeEmail({
    subject: `SOS from a driver, ${day === manilaWords(now).day ? "" : `${dayAndMonth}, `}${clock}`,
    heading: "SOS from a driver",
    paragraphs: [
      `An SOS from a driver came in at ${clock} on ${day}. On the admin page you see who it is and where, and you can call.`,
      ...(url ? [] : ["Open the admin page and press SOS in the menu."]),
    ],
    button: url ? { label: "Open the SOS", url } : null,
    small: "Other admins may have this email too. On the admin page you see whether somebody has already taken the SOS.",
  });
}

/** An admin asks for it, to see that a real one would arrive. The time tells two tests apart. */
export function sosTestEmail({ sentAt, url }: { sentAt: Date; url: string | null }): OfficeEmail {
  const { clock, day } = manilaWords(sentAt);
  return officeEmail({
    subject: "Test of the SOS email",
    heading: "This is only a test",
    paragraphs: [
      "No driver needs help. When a driver presses SOS, an email like this comes to this address.",
      'Did you find it in Spam? Mark it as "Not spam", so that a real one comes to your inbox.',
    ],
    button: url ? { label: "Open the admin page", url } : null,
    small: `Sent at ${clock} on ${day}.`,
  });
}
