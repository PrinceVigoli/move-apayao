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

test("legalContact falls back to the support address", () => {
  const c = legalContact("privacy");
  assert.match(c.email, /@/);
  assert.equal(legalContact("support").title, "Service support");
});

test("the box people agree to says what the app does (release 2)", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  const box = read("../components/ConsentBlock.tsx");
  for (const line of [
    "We collect your name, contact details, profile photo, bookings, chat messages and photos, and your location while you book or ride.",
    "The driver of your e-jeep or c-trike sees your name and where you get on and off. A c-trike driver also gets your photo, phone number and chat. An e-jeep driver sees your photo and live location only while you share your location. E-trike drivers see where people wait, not who.",
    "The LGU and DOST project team see trip records for operations and safety. Provincial administrators and superadmins can read chats for safety, support and disputes.",
    "You can ask us to delete your data. Open Profile, then Privacy & security.",
  ]) {
    assert.ok(box.includes(`"${line}"`), line);
  }
  // There is no data download, and the row has this name in Profile.
  assert.doesNotMatch(box, /download|Account & security/i);
  assert.match(read("../app/(tabs)/profile.tsx"), /title="Privacy & security"/);
});

test("the email link in the legal pages is as big to tap as every other control", () => {
  const source = readFileSync(new URL("../components/LegalDocumentView.tsx", import.meta.url), "utf8");
  assert.match(source, /contactLink: \{ minHeight: MIN_TARGET, /);
  assert.doesNotMatch(source, /MIN_TARGET - \d/);
});
