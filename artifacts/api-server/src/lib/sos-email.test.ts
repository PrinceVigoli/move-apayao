import assert from "node:assert/strict";
import { test } from "node:test";
import { sosEmail, sosTestEmail, type OfficeEmail } from "./sos-email";

const PRESSED = new Date("2026-12-28T10:05:40Z");
const SOS_URL = "https://admin.example.com/sos/12";

/** What a person reads in the HTML part. */
const words = (email: OfficeEmail) => email.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const links = (email: OfficeEmail) => [...email.html.matchAll(/<a\s[^>]*href="([^"]*)"[^>]*>\s*([^<]*?)\s*<\/a>/g)].map(([, href, label]) => [label, href]);

test("the email says when the SOS came in and leads to it", () => {
  const email = sosEmail({ raisedAt: PRESSED, url: SOS_URL }, new Date("2026-12-28T15:59:00Z"));
  const [heading, first, small] = [
    "SOS from a driver",
    // Not "pressed at": without signal a phone sends it later.
    "An SOS from a driver came in at 6:05 PM on 28 Dec 2026. On the admin page you see who it is and where, and you can call.",
    "Other admins may have this email too. On the admin page you see whether somebody has already taken the SOS.",
  ];
  assert.equal(email.subject, "SOS from a driver, 6:05 PM");
  assert.equal(email.text, [heading, first, `Open the SOS:\n${SOS_URL}`, small].join("\n\n"));
  assert.equal(words(email), [heading, first, "Open the SOS", small].join(" "));
  assert.deepEqual(links(email), [["Open the SOS", SOS_URL]]);
});

test("without the address of the admin page the email says where to look", () => {
  const email = sosEmail({ raisedAt: PRESSED, url: null });
  assert.match(email.text, /\n\nOpen the admin page and press SOS in the menu\.\n\n/);
  assert.match(words(email), / Open the admin page and press SOS in the menu\. /);
  assert.deepEqual(links(email), []);
  assert.doesNotMatch(email.text + email.html, /https?:|null|undefined/);
});

test("an SOS from yesterday, told only now because the server was away: the subject says the day", () => {
  // One minute past midnight in Manila.
  const { subject } = sosEmail({ raisedAt: PRESSED, url: SOS_URL }, new Date("2026-12-28T16:01:00Z"));
  assert.equal(subject, "SOS from a driver, 28 Dec, 6:05 PM");
});

test("the test email can't be taken for a real one, and says what to do when it was in Spam", () => {
  const url = "https://admin.example.com/sos";
  const email = sosTestEmail({ sentAt: PRESSED, url });
  const told = [
    "This is only a test",
    "No driver needs help. When a driver presses SOS, an email like this comes to this address.",
    'Did you find it in Spam? Mark it as "Not spam", so that a real one comes to your inbox.',
  ];
  assert.equal(email.subject, "Test of the SOS email");
  assert.equal(email.text, [...told, `Open the admin page:\n${url}`, "Sent at 6:05 PM on 28 Dec 2026."].join("\n\n"));
  assert.equal(words(email), [...told, "Open the admin page", "Sent at 6:05 PM on 28 Dec 2026."].join(" "));
  assert.deepEqual(links(email), [["Open the admin page", url]]);

  const nowhere = sosTestEmail({ sentAt: PRESSED, url: null });
  assert.equal(nowhere.text, [...told, "Sent at 6:05 PM on 28 Dec 2026."].join("\n\n"));
  assert.deepEqual(links(nowhere), []);
});

test("the time is the one of Manila, with a normal blank before AM and PM", () => {
  for (const [at, clock, day] of [
    ["2026-12-31T16:00:00Z", "12:00 AM", "1 Jan 2027"],
    ["2026-09-05T04:07:00Z", "12:07 PM", "5 Sep 2026"],
    ["2026-06-30T23:59:59Z", "7:59 AM", "1 Jul 2026"],
  ] as const) {
    const email = sosEmail({ raisedAt: new Date(at), url: SOS_URL }, new Date(at));
    assert.equal(email.subject, `SOS from a driver, ${clock}`);
    assert.ok(email.text.includes(`An SOS from a driver came in at ${clock} on ${day}.`), email.text);
    assert.doesNotMatch(email.subject + email.text + email.html, /[\u00a0\u202f]/);
  }
});

test("neither email can hold a name, a plate or a place: whatever is known about the driver, the email is the same", () => {
  const secret = {
    driverName: "Wilma Accad", name: "Wilma Accad", plate: "ABC 123", municipality: "Luna", place: "Luna Public Market",
    lat: 18.3098, lon: 121.366, phone: "+639171234567", note: "The passenger is hurt",
  };
  const raised = { raisedAt: PRESSED, url: SOS_URL };
  assert.deepEqual(sosEmail({ ...raised, ...secret }), sosEmail(raised));
  const sent = { sentAt: PRESSED, url: null };
  assert.deepEqual(sosTestEmail({ ...sent, ...secret }), sosTestEmail(sent));
});
