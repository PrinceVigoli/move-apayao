import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PRIVACY_VERSION,
  TERMS_VERSION,
  getLegalDocument,
  isKnownLinkTarget,
  legalDocuments,
  parseInline,
  privacy,
  sectionHeading,
  terms,
  type LegalBlock,
} from "./index";

const documents = Object.values(legalDocuments);

function blockTexts(block: LegalBlock): string[] {
  return block.type === "p" ? [block.text] : block.items;
}

describe("legal documents", () => {
  for (const doc of documents) {
    describe(doc.key, () => {
      it("has a title, description, lead and sections", () => {
        assert.ok(doc.title.trim());
        assert.ok(doc.description.trim());
        assert.ok(doc.lead.trim());
        assert.ok(doc.sections.length > 0);
      });

      it("has unique, URL-safe section ids", () => {
        const ids = doc.sections.map((s) => s.id);
        assert.equal(new Set(ids).size, ids.length);
        for (const id of ids) assert.match(id, /^[a-z][a-z0-9-]*$/);
      });

      it("has no empty titles, blocks, lists or list items", () => {
        for (const section of doc.sections) {
          assert.ok(section.title.trim(), `${section.id} title`);
          assert.ok(section.blocks.length > 0, `${section.id} has no blocks`);
          for (const block of section.blocks) {
            if (block.type === "ul") {
              assert.ok(block.items.length > 0, `${section.id} empty list`);
            }
            for (const text of blockTexts(block)) {
              assert.ok(text.trim(), `${section.id} empty text`);
            }
          }
        }
      });

      it("only links to known targets and has no stray markers", () => {
        const texts = [
          doc.lead,
          ...doc.sections.flatMap((s) => s.blocks.flatMap(blockTexts)),
        ];
        for (const text of texts) {
          for (const node of parseInline(text)) {
            if (node.type === "link") {
              assert.ok(
                isKnownLinkTarget(node.target),
                `unknown link target "${node.target}" in: ${text.slice(0, 60)}`,
              );
              assert.ok(node.text.trim());
            } else {
              assert.doesNotMatch(node.text, /\*\*|\]\(|\[[^\]]*\]/, text.slice(0, 60));
            }
          }
        }
      });

      it("carries the document version", () => {
        assert.equal(doc.version, doc.key === "terms" ? TERMS_VERSION : PRIVACY_VERSION);
        assert.match(doc.version, /^\d{4}-\d{2}-\d{2}$/);
        assert.equal(getLegalDocument(doc.key), doc);
      });
    });
  }

  it("numbers section headings from 1", () => {
    assert.equal(sectionHeading(0, terms.sections[0]!), "1. Accepting these Terms");
  });
});

describe("required content", () => {
  const ids = (doc: typeof terms) => doc.sections.map((s) => s.id);
  const fullText = (doc: typeof terms) =>
    [doc.lead, ...doc.sections.flatMap((s) => [s.title, ...s.blocks.flatMap(blockTexts)])].join("\n");

  it("terms keeps the original ten topics and adds the new ones", () => {
    for (const id of [
      "acceptance", "service", "accounts", "bookings", "drivers",
      "location-contact", "safety", "prohibited", "changes", "law",
      "reservations", "ratings", "driver-apps", "trackers", "offline-data", "charging-stations",
    ]) {
      assert.ok(ids(terms).includes(id), `terms missing ${id}`);
    }
  });

  it("privacy has the sections later parts depend on", () => {
    for (const id of ["wellness", "trip-sharing", "trip-chat", "trackers", "device-data", "ratings-feedback", "admin-reports", "location-trips"]) {
      assert.ok(ids(privacy).includes(id), `privacy missing ${id}`);
    }
  });

  it("privacy states the retention periods and OpenStreetMap attribution", () => {
    const text = fullText(privacy);
    assert.match(text, /90 days/);
    assert.match(text, /30 days/);
    assert.match(text, /audit log/);
    assert.match(text, /Map data © OpenStreetMap contributors/);
    assert.match(text, /No third party receives trip trails/);
  });

  it("terms names the pilot area, both driver apps and the age rule", () => {
    const text = fullText(terms);
    assert.match(text, /Pudtol–Luna/);
    assert.match(text, /MOVE E-Jeep Driver/);
    assert.match(text, /MOVE Trike Driver/);
    assert.match(text, /18 or older/);
  });
});

describe("parseInline", () => {
  it("splits text, bold and link runs", () => {
    assert.deepEqual(parseInline("a **b** [c](privacy) d"), [
      { type: "text", text: "a " },
      { type: "bold", text: "b" },
      { type: "text", text: " " },
      { type: "link", text: "c", target: "privacy" },
      { type: "text", text: " d" },
    ]);
  });

  it("recognises known targets only", () => {
    assert.ok(isKnownLinkTarget("terms"));
    assert.ok(isKnownLinkTarget("https://privacy.gov.ph/data-privacy-act/"));
    assert.ok(!isKnownLinkTarget("https://example.com"));
    assert.ok(!isKnownLinkTarget("nope"));
  });
});

describe("versions", () => {
  it("are ISO dates that compare as strings", () => {
    assert.match(TERMS_VERSION, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(PRIVACY_VERSION, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok("2026-11-04" < PRIVACY_VERSION);
    assert.ok("2026-10-30" < TERMS_VERSION);
  });
});
