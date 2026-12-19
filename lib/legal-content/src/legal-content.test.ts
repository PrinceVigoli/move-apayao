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

  const sectionText = (doc: typeof terms, id: string) => {
    const section = doc.sections.find((s) => s.id === id);
    assert.ok(section, `missing section ${id}`);
    return [section.title, ...section.blocks.flatMap(blockTexts)].join("\n");
  };

  it("privacy states retention periods and audit logging in the right sections", () => {
    assert.match(sectionText(privacy, "trip-chat"), /90 days/);
    assert.match(sectionText(privacy, "trip-chat"), /audit log/);
    assert.match(sectionText(privacy, "wellness"), /30 days/);
    assert.match(sectionText(privacy, "wellness"), /audit log/);
  });

  // Spec 2026-12-18 (anonymous wellness statistics).
  it("privacy's wellness section describes the anonymous statistics, without a new notice version", () => {
    const wellness = sectionText(privacy, "wellness");
    assert.doesNotMatch(wellness, /Wellness data is not included in routine reports/);
    assert.match(wellness, /Individual wellness data is not included in routine reports/);
    assert.match(wellness, /at least three drivers/);
    assert.match(wellness, /anonymous monthly statistics/);
    assert.match(wellness, /DOST reporting/);
    assert.match(wellness, /no names or identifiers/);
    assert.match(wellness, /kept after the summaries are deleted/);
    // Drivers are asked again through the wellness consent; nobody re-accepts the whole notice.
    assert.equal(PRIVACY_VERSION, "2026-12-15");
  });

  // Final review C-I1 and C-I2.
  it("privacy describes driver SOS, the trike passenger photo and on-device chat", () => {
    const sos = sectionText(privacy, "driver-sos");
    assert.match(sos, /even if the driver is offline or off shift/);
    assert.match(sos, /provincial administrators and the municipal administrators/);
    assert.match(sos, /account is deleted.*SOS record is kept/s);
    assert.match(sectionText(privacy, "security"), /driver who accepted your trip sees your photo/);
    const device = sectionText(privacy, "device-data");
    assert.match(device, /trip chat messages/);
    assert.match(device, /passenger’s profile photo/);
  });

  it("states the OpenStreetMap attribution and no third-party trails", () => {
    const text = sectionText(privacy, "location-trips");
    assert.match(text, /Map data © OpenStreetMap contributors/);
    assert.match(text, /No third party receives trip trails/);
    assert.match(fullText(terms), /Map data © OpenStreetMap contributors/);
  });

  it("uses no banned wording", () => {
    // The National Privacy Commission is a real body named in the rights section.
    for (const doc of documents) {
      const text = fullText(doc).replaceAll("National Privacy Commission", "");
      assert.doesNotMatch(text, /commission/i, doc.key);
    }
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
    assert.ok("2026-10-30" < TERMS_VERSION);
  });
});
