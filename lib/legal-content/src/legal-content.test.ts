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
    for (const id of ["wellness", "trip-sharing", "trip-chat", "trackers", "device-data", "ratings-feedback", "admin-reports", "location-trips", "etrike-waits"]) {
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
  it("privacy's wellness section describes the anonymous statistics", () => {
    const wellness = sectionText(privacy, "wellness");
    assert.doesNotMatch(wellness, /Wellness data is not included in routine reports/);
    assert.match(wellness, /Individual wellness data is not included in routine reports/);
    assert.match(wellness, /at least three drivers/);
    assert.match(wellness, /anonymous monthly statistics/);
    assert.match(wellness, /DOST reporting/);
    assert.match(wellness, /no names or identifiers/);
    assert.match(wellness, /kept after the summaries are deleted/);
  });

  // Final review C-I1 and C-I2.
  it("privacy describes driver SOS, the trike passenger photo and on-device chat", () => {
    const sos = sectionText(privacy, "driver-sos");
    assert.match(sos, /even if the driver is offline or off shift/);
    assert.match(sos, /are alerted on the admin page and by email \(the provincial administrators, the superadmins and the municipal administrators of the driver’s town\)\./);
    // An office account can't register a phone.
    assert.doesNotMatch(sos, /push/i);
    assert.match(sos, /The email says only that a driver sent an SOS and when, not who or where\./);
    assert.match(sos, /The provincial administrators and superadmins also see the name of the passenger who ordered the ride\./);
    assert.match(sos, /what the office writes when it closes the SOS are kept/);
    assert.match(sos, /account is deleted.*SOS record is kept/s);
    assert.match(sectionText(privacy, "security"), /driver who accepted your trip sees your photo/);
    const device = sectionText(privacy, "device-data");
    assert.match(device, /trip chat messages/);
    assert.match(device, /passenger’s phone number and profile photo from a current trip/);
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

  it("terms names the service area and the age rule", () => {
    const text = fullText(terms);
    assert.match(text, /Pudtol–Luna/);
    assert.match(text, /18 or older/);
  });
});

// The texts the owner approved on 2026-12-24 for release 2.
describe("release 2 texts", () => {
  const sectionText = (doc: typeof terms, id: string) => {
    const section = doc.sections.find((s) => s.id === id);
    assert.ok(section, `missing section ${id}`);
    return section.blocks.flatMap(blockTexts).join("\n");
  };
  const fullText = (doc: typeof terms) =>
    [doc.lead, ...doc.sections.flatMap((s) => [s.title, ...s.blocks.flatMap(blockTexts)])].join("\n");
  const includesAll = (text: string, phrases: string[]) => {
    for (const phrase of phrases) assert.ok(text.includes(phrase), phrase);
  };

  it("both documents use the new app names, and never the old ones", () => {
    for (const doc of documents) {
      assert.ok(doc.lead.includes("the MOVE LGU Driver and MOVE C-trike Driver apps"), doc.key);
      assert.doesNotMatch(fullText(doc), /MOVE E-Jeep Driver|MOVE Trike Driver|formerly/, doc.key);
    }
    includesAll(sectionText(terms, "driver-apps"), ["**MOVE LGU Driver**", "**MOVE C-trike Driver**"]);
    includesAll(sectionText(privacy, "wellness"), ["agree in the MOVE LGU Driver app"]);
  });

  it("neither document says pilot, promises a download or shows a note to ourselves", () => {
    for (const doc of documents) {
      assert.doesNotMatch(fullText(doc), /pilot/i, doc.key);
      assert.doesNotMatch(fullText(doc), /download/i, doc.key);
      assert.doesNotMatch(fullText(doc), /\bDPO\b/, doc.key);
    }
  });

  it("privacy says how long chat photos are kept and who can open them", () => {
    includesAll(sectionText(privacy, "trip-chat"), [
      "from the time a driver accepts a c-trike ride until 30 minutes after the ride is completed. If the ride is cancelled, the chat closes at once.",
      "Both can still read the messages and see the photos in that trip until they are deleted.",
      "a location pin that the passenger chooses to share",
      "Backups can hold them longer, until the backup itself is deleted. If a location pin is reported, its place stays in the report after the chat is deleted.",
      "photos that either person takes or chooses to send",
      "Location details inside a photo file are removed before we store it.",
      "Messages and photos are kept for 90 days after the trip ends, and longer while an incident or report about the trip is open.",
      "MOVE Apayao provincial administrators and superadmins can read trip chats and open their photos",
      "Each time an administrator opens a chat or a photo, the access is recorded in the audit log.",
    ]);
    includesAll(sectionText(privacy, "collection"), [
      "the points on the road where you ask to get on or off, e-trike waiting records, trip chat messages and photos,",
    ]);
  });

  it("privacy says the camera opens only after a tap", () => {
    includesAll(sectionText(privacy, "security"), [
      "The passenger app and the MOVE C-trike Driver app use the camera only when you tap the camera button in a trip chat.",
      "You can refuse and choose a photo from your phone instead, or send no photo.",
    ]);
  });

  it("privacy says who sees drivers who are online", () => {
    includesAll(sectionText(privacy, "sharing"), [
      "Signed-in passengers see on the map the c-trikes that are online and free: the driver’s first name, photo, rating or “new driver”, plate, vehicle colour and live location.",
      "e-trikes on duty (plate, route and live location) and the e-jeep (live location and free places), without the driver’s name",
      "An e-jeep receipt shows the driver’s first name and last initial.",
      "After a c-trike ride, the passenger can still open that trip and see the driver’s full name, photo, rating, number of trips and plate, but not the phone number.",
    ]);
  });

  it("privacy says what the e-jeep driver sees, and until when", () => {
    includesAll(sectionText(privacy, "sharing"), [
      "The driver of an e-jeep sees the passenger list of that trip: names, places booked, where people get on and off, who is on board, who was not there, and who cancelled, with the reason if they chose one.",
      "After the trip, the driver can open the list only on that day and the day after. The reservations are kept, and MOVE Apayao provincial administrators and superadmins can still open the list.",
    ]);
  });

  it("privacy says pickup sharing goes on after the e-jeep passes the stop", () => {
    const text = sectionText(privacy, "security");
    includesAll(text, [
      "Sharing is available from one hour before departure, while your reservation screen is open.",
      "when the driver marks you on board or not there, when the trip ends, and at the latest one hour after the planned arrival",
      "It does not stop when the e-jeep passes your stop, so the driver can still find you.",
      "they are saved with your reservation as the nearest point on the road",
      "you may choose to share your current position and profile photo with the driver assigned to your confirmed reservation. They are shown with your name, which the driver also sees in the passenger list when you do not share.",
    ]);
    assert.doesNotMatch(text, /pass the pickup stop/);
  });

  it("privacy describes e-trike waiting records", () => {
    assert.equal(privacy.sections.find((s) => s.id === "etrike-waits")?.title, "E-trike waiting records");
    includesAll(sectionText(privacy, "etrike-waits"), [
      "When you tell us in the app that you are waiting for an e-trike, at a stop or at a point on the map, we keep a record of that wait.",
      "The point is the nearest point on the road, not the exact position of your phone. If you stand beside the road, it can be very close to where you are.",
      "MOVE Apayao provincial administrators and superadmins see how many people wait or waited at each stop, not who.",
      "see where people are waiting and how many, not who",
      "a wait ends after 20 minutes",
      "The records are kept after that for service planning. They have no fixed end date yet.",
      "The record stays without your name, with the stop and the times, and a point on the road is rounded to about one kilometre.",
    ]);
  });

  it("privacy says what stays on the phone", () => {
    includesAll(sectionText(privacy, "device-data"), [
      "A chat photo that is not sent yet is kept until it is sent, you delete it or you sign out. After one day it is removed the next time the app runs.",
      "the MOVE office’s phone number",
      "The passenger app may keep the driver’s name, photo and plate from recent c-trike trips, and the driver’s phone number from a current trip. The MOVE C-trike Driver app may keep the passenger’s name, pickup, destination and chat from recent trips, and the passenger’s phone number and profile photo from a current trip.",
      "The MOVE LGU Driver app may keep the passenger lists of trips until the day after the trip. After that they are removed the next time the app runs.",
      "A few things stay after you sign out: settings, such as the voice language; without signal, the key that tells our server that you signed out, until it is sent; and an SOS that could not be sent, with its location, until the same driver signs in again and it is sent.",
      "If the app signs you out by itself, messages, photos and location points that were not sent yet stay on the phone until somebody signs in again.",
      "The apps tell Android not to put this information in your online backup.",
    ]);
  });

  it("privacy says GPS points, backups and the e-trike distance are kept", () => {
    includesAll(sectionText(privacy, "retention"), [
      "GPS points from driver phones and vehicle trackers, and the road taken on each c-trike trip, are kept for route planning, distances and safety. They are not deleted because of their age.",
      "the points from the driver’s phone are deleted, the tracker points stay without the driver’s name, and the location trail of an SOS stays as safety evidence",
      "Backups can still hold deleted data until the backup itself is deleted.",
    ]);
    includesAll(sectionText(privacy, "location-trips"), [
      "For e-trike drivers, the distance driven while online on an assigned route, including driving to and from it, is recorded with the driver, the route and the times for the project’s DOST statistics. For e-jeeps and c-trikes, the distance of each trip is recorded.",
      "These records stay, without the driver’s name, if the account is deleted.",
    ]);
  });

  it("privacy says c-trike ride where only c-trikes are meant", () => {
    includesAll(sectionText(privacy, "trip-sharing"), ["A passenger on a c-trike ride can create a link"]);
    includesAll(sectionText(privacy, "security"), ["On a c-trike ride, the driver who accepted your trip sees your photo"]);
  });

  it("terms names three services, and only c-trikes are matched", () => {
    const text = sectionText(terms, "service");
    includesAll(text, [
      "three kinds of service",
      "**E-trike hop-on rides** along routes set by the LGU: wait at a stop or beside the road on the route, and ride the next e-trike that has room.",
      "**C-trike rides**, point-to-point, requested in the app and matched with an approved available driver.",
      "Payment is currently in cash to the driver or operator.",
    ]);
    assert.doesNotMatch(text, /C-Trike and E-Trike/);
  });

  it("terms sends each driver to the right app, and names c-trikes where only they are meant", () => {
    includesAll(sectionText(terms, "driver-apps"), [
      "E-jeep and e-trike drivers use **MOVE LGU Driver**, and c-trike drivers use **MOVE C-trike Driver**.",
    ]);
    assert.equal(terms.sections.find((s) => s.id === "bookings")?.title, "C-trike rides");
  });

  it("terms explains the fare, no-shows and photos in the chat", () => {
    includesAll(sectionText(terms, "bookings"), [
      "The fare is set when a driver accepts and includes the driver’s way to you.",
      "If it is more than ₱10 above the estimate, the app then asks whether you keep the ride or cancel for free. If you do not answer within 30 seconds, also when you have no signal, the ride is kept at the new fare.",
    ]);
    includesAll(sectionText(terms, "reservations"), [
      "A reservation is recorded as a no-show when the driver marks that you were not there, or when the trip ends and the driver has not marked you on board. Make sure that the driver marks you when you get on.",
    ]);
    assert.doesNotMatch(sectionText(terms, "reservations"), /by the departure time/);
    includesAll(sectionText(terms, "location-contact"), [
      "do not send photos of other people without their permission",
      "Chats and photos are kept and can be seen by MOVE Apayao administrators",
    ]);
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

  it("are the days of the last changes: release 2 for the Terms, the SOS section for the Privacy Notice", () => {
    assert.equal(TERMS_VERSION, "2026-12-24");
    assert.equal(PRIVACY_VERSION, "2026-12-29");
  });
});
