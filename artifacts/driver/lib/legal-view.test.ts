import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { legalDocuments, terms, privacy } from "@workspace/legal-content";
import {
  buildLegalViewByKey,
  formatLegalVersion,
  legalContact,
  parseLegalDocParam,
  resolveLegalLink,
} from "./legal-view";

test("resolveLegalLink opens terms and privacy in the app", () => {
  assert.deepEqual(resolveLegalLink("terms"), { kind: "document", doc: "terms" });
  assert.deepEqual(resolveLegalLink("privacy"), { kind: "document", doc: "privacy" });
});

test("resolveLegalLink sends delete-account to the website and allowlisted URLs out", () => {
  assert.deepEqual(resolveLegalLink("delete-account"), { kind: "website", page: "delete-account" });
  assert.deepEqual(resolveLegalLink("https://privacy.gov.ph/data-privacy-act/"), {
    kind: "external",
    url: "https://privacy.gov.ph/data-privacy-act/",
  });
});

test("resolveLegalLink ignores unknown targets", () => {
  assert.deepEqual(resolveLegalLink("https://evil.example/"), { kind: "none" });
  assert.deepEqual(resolveLegalLink("javascript:alert(1)"), { kind: "none" });
  assert.deepEqual(resolveLegalLink(""), { kind: "none" });
});

test("every link in the bundled documents resolves to an action", () => {
  for (const key of ["terms", "privacy"] as const) {
    const view = buildLegalViewByKey(key);
    const runs = [
      ...view.lead,
      ...view.sections.flatMap((s) =>
        s.blocks.flatMap((b) => (b.kind === "p" ? b.runs : b.items.flat())),
      ),
    ];
    for (const run of runs) {
      if (run.type === "link") assert.notEqual(resolveLegalLink(run.target).kind, "none", run.target);
    }
  }
});

test("parseLegalDocParam accepts only terms and privacy", () => {
  assert.equal(parseLegalDocParam("terms"), "terms");
  assert.equal(parseLegalDocParam(["privacy", "x"]), "privacy");
  assert.equal(parseLegalDocParam("delete-account"), null);
  assert.equal(parseLegalDocParam(undefined), null);
});

test("buildLegalView numbers sections and carries the version", () => {
  const view = buildLegalViewByKey("terms");
  assert.equal(view.sections.length, terms.sections.length);
  assert.match(view.sections[0]!.heading, /^1\. /);
  assert.equal(formatLegalVersion(view.version), `Version ${terms.version}`);
  assert.equal(buildLegalViewByKey("privacy").version, privacy.version);
});

test("sections that ask for contact get it, others do not", () => {
  for (const key of ["terms", "privacy"] as const) {
    const view = buildLegalViewByKey(key);
    view.sections.forEach((section, i) => {
      const want = legalDocuments[key].sections[i]!.contact;
      if (!want) assert.equal(section.contact, null);
      else assert.equal(section.contact?.title, want === "privacy" ? "Privacy requests" : "Service support");
    });
  }
  const privacyContacts = buildLegalViewByKey("privacy").sections.filter((s) => s.contact);
  assert.ok(privacyContacts.length > 0);
});

test("the box drivers agree to says who sees them while online, for each app (release 2)", () => {
  const box = readFileSync(new URL("../components/ConsentBlock.tsx", import.meta.url), "utf8");
  const trike = [
    "We collect your name, contact details, licence and vehicle details, your location while you are online, during trips and during an SOS, and your chat messages and photos.",
    "While you are online, passengers see your first name, photo, rating, vehicle, plate and live location. During a ride your passenger also sees your full name, phone number and number of trips. After the ride they no longer see your phone number. They see your location again only when you are online and free, like every passenger.",
    "Your passenger can send a link to family or friends. Anyone with the link sees your first name and last initial, your plate and, until the ride ends, your live location.",
    "The LGU and DOST project team see trip and location records for operations, safety and reports. Provincial administrators and superadmins can read chats for safety, support and disputes.",
  ];
  const lgu = [
    "We collect your name, contact details, licence and vehicle details, and your location while you are online, during trips and during an SOS.",
    "While you are online, passengers see your vehicle and its live location. For an e-trike they also see the plate and the route. E-jeep receipts show your first name and last initial.",
    "The LGU and DOST project team see trip and location records for operations, safety and reports.",
  ];
  const picked = /APP_VARIANT === "trike"\s*\? \[([^\]]+)\]\s*: \[([^\]]+)\]/.exec(box);
  assert.ok(picked, "the text is chosen by APP_VARIANT");
  const lines = (part: string) => [...part.matchAll(/^\s*"([^"]+)",$/gm)].map((m) => m[1]);
  assert.deepEqual(lines(picked[1]!.replaceAll("\r\n", "\n")), trike);
  assert.deepEqual(lines(picked[2]!.replaceAll("\r\n", "\n")), lgu);
  // The app sends the position the whole time a driver is online, not only on trips.
  assert.match(box.replace(/\s+/g, " "), /including my location while I am online, during trips and during an SOS, to provide rides/);
  assert.match(box, /import \{ APP_VARIANT \} from "@\/lib\/app-variant";/);
  assert.doesNotMatch(box, /live location during their trip/);
});

test("Help & support on a phone without an email app shows the address", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  const legal = read("./legal.ts");
  assert.match(legal, /const SUPPORT = legalContact\("support"\);/);
  assert.match(legal, /openSupportEmail\(\)\.catch\(\(\) => Alert\.alert\(`Email us at \$\{SUPPORT\.email\}`\)\)/);
  assert.match(read("../app/(tabs)/profile.tsx"), /label="Help & support"\s*onPress=\{contactSupport\}/);
});

test("legalContact falls back to the support address", () => {
  const c = legalContact("privacy");
  assert.match(c.email, /@/);
  assert.equal(legalContact("support").title, "Service support");
});
