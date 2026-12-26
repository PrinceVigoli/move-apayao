import assert from "node:assert/strict";
import { Writable } from "node:stream";
import test from "node:test";
import { inflateSync } from "node:zlib";
import type { AdminScope } from "../admin-scope";
import { pdfSafeText } from "../pdf-kit";
import { REPORT_KEYS } from "./index";
import type { ReportDocument } from "./common";
import { pdfCellText, writeReportPdf } from "./render-pdf";
import { summarizeTrips, trikeTripRow, tripsDocument } from "./trips";

const PROVINCE: AdminScope = { kind: "province" };
const meta = { generatedAt: new Date("2027-03-10T16:30:00Z"), generatedBy: "Office Admin" };

async function render(doc: ReportDocument): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const out = new Writable({
    write(chunk: Buffer, _enc, cb) {
      chunks.push(chunk);
      cb();
    },
  });
  await writeReportPdf(doc, meta, out);
  return Buffer.concat(chunks);
}

const pageCount = (pdf: Buffer): number => (pdf.toString("latin1").match(/\/Type \/Page\b(?!s)/g) ?? []).length;

/** What is written on each page, one line per piece of text. */
function pageTexts(pdf: Buffer): string[][] {
  const winAnsi = new TextDecoder("windows-1252");
  return [...pdf.toString("latin1").matchAll(/\/FlateDecode\n>>\nstream\n([\s\S]*?)\nendstream/g)]
    .map((stream) => inflateSync(Buffer.from(stream[1]!, "latin1")).toString("latin1"))
    .map((content) =>
      [...content.matchAll(/\[(.*)\] TJ/g)].map((line) =>
        winAnsi.decode(Buffer.from([...line[1]!.matchAll(/<([0-9a-f]*)>/g)].map((part) => part[1]).join(""), "hex")),
      ),
    );
}

function fixture(key: string, title: string): ReportDocument {
  return {
    key,
    title,
    period: { from: "2027-03-01", to: "2027-03-07" },
    notes: ["Km are measured km of completed trips.", "Niño’s route — “Pudtol” ₱ ✓"],
    kpiTables: [
      {
        columns: ["E-Trike", "E-Jeep", "All services"],
        rows: [
          { label: "Total", type: "int", values: [3, 12, 15] },
          { label: "Total recorded fares PHP", type: "money", values: [1234.5, null, 1234.5] },
          { label: "Total km", type: "km", values: [10.255, 20, 30.255] },
          { label: "No-show rate", type: "percent", values: [null, 0.125, 0.125] },
          { label: "Average rating", type: "rating", values: [4.5, null, 4.5] },
        ],
      },
    ],
    sheets: [{ name: "Detail", columns: [{ header: "Reference", key: "ref", type: "text" }], rows: [{ ref: "T-1" }] }],
    tops: [
      {
        title: "Busiest days",
        columns: [
          { header: "Date", key: "date", type: "date" },
          { header: "Trips", key: "trips", type: "int" },
        ],
        rows: [
          { date: "2027-03-02", trips: 9 },
          { date: "2027-03-03", trips: 4 },
        ],
      },
      {
        title: "Longest outages",
        columns: [
          { header: "Plate", key: "plate", type: "text" },
          { header: "Started", key: "at", type: "datetime" },
          { header: "Minutes", key: "min", type: "number" },
        ],
        rows: [{ plate: "ABC 123", at: new Date("2027-03-03T01:00:00Z"), min: 90.5 }],
      },
    ],
  };
}

for (const key of REPORT_KEYS) {
  test(`writeReportPdf (${key}): a non-empty PDF that starts %PDF and ends %%EOF`, async () => {
    const pdf = await render(fixture(key, `Report ${key}`));
    assert.ok(pdf.length > 1000);
    assert.equal(pdf.subarray(0, 4).toString("latin1"), "%PDF");
    assert.match(pdf.subarray(-16).toString("latin1"), /%%EOF\s*$/);
    assert.equal(pageCount(pdf), 1);
  });
}

test("writeReportPdf: the real trips document renders, even with no data", async () => {
  const doc = tripsDocument(
    { period: { from: "2027-03-01", to: "2027-03-07" }, rows: [], totalRows: 0, truncated: false, summary: summarizeTrips([]) },
    PROVINCE,
  );
  const pdf = await render(doc);
  assert.equal(pdf.subarray(0, 4).toString("latin1"), "%PDF");
  assert.equal(pageTexts(pdf).flat().filter((line) => line === "No data for this period.").length, 4, "one per small table");
});

test("writeReportPdf: every small table of the trips report is printed, each whole on one page", async () => {
  // Ten days, ten hours, ten pickup places and ten places without a driver.
  const rows = Array.from({ length: 10 }, (_, i) =>
    trikeTripRow({
      id: i + 1,
      createdAt: new Date(Date.UTC(2027, 2, 1 + i, i)),
      vehicleClass: null,
      requestedClass: "ctrike",
      passengerId: `passenger-${i}`,
      terminalName: `Terminal ${String.fromCharCode(65 + i)}`,
      pickupLat: 18.3,
      pickupLon: 121.37,
      dropoffLat: 18.2,
      dropoffLon: 121.4,
      driverName: null,
      plate: null,
      distanceKm: 2,
      travelledKm: null,
      travelledKmSource: null,
      fareAmount: 40,
      status: "cancelled",
      rating: null,
      cancelledByRole: "system",
      cancelStage: "requested",
      cancelReasonCode: "no_driver_found",
    }),
  );
  const doc = tripsDocument(
    { period: { from: "2027-02-01", to: "2027-02-28" }, rows, totalRows: rows.length, truncated: false, summary: summarizeTrips(rows) },
    PROVINCE,
  );
  const pages = pageTexts(await render(doc));
  assert.equal(doc.tops.length, 4);
  for (const top of doc.tops) {
    const page = pages.find((lines) => lines.includes(top.title));
    assert.ok(page, `${top.title} is printed`);
    const table = page.slice(page.indexOf(top.title));
    assert.equal(top.rows.length, 10);
    for (const row of top.rows) {
      const label = String(row[top.columns[0]!.key]);
      assert.ok(table.includes(label), `${top.title}: ${label} is on the page of its heading`);
    }
  }
});

test("writeReportPdf: a report with no top tables or no rows still renders", async () => {
  const doc = fixture("safety", "Incidents, feedback and tracker alerts");
  doc.tops = [{ ...doc.tops[0]!, rows: [] }];
  doc.sheets = [];
  const pdf = await render(doc);
  assert.equal(pdf.subarray(0, 4).toString("latin1"), "%PDF");
});

test("writeReportPdf: a long KPI table runs onto more pages (A4 portrait)", async () => {
  const doc = fixture("trips", "Trips and ridership");
  doc.kpiTables[0]!.rows = Array.from({ length: 150 }, (_, i) => ({ label: `Figure ${i}`, type: "int" as const, values: [i, i, i] }));
  const pdf = await render(doc);
  assert.ok(pageCount(pdf) >= 3);
  assert.match(pdf.toString("latin1"), /\/MediaBox \[0 0 595\.28 841\.89\]/);
});

test("writeReportPdf: a runaway value does not break the layout", async () => {
  const doc = fixture("drivers", "Driver and vehicle performance");
  doc.tops[1]!.rows = [{ plate: "x".repeat(5_000), at: null, min: Number.NaN }];
  const pdf = await render(doc);
  assert.equal(pdf.subarray(0, 4).toString("latin1"), "%PDF");
});

test("pdfCellText formats each cell type like the Excel units", () => {
  assert.equal(pdfCellText("money", 1234.5), "PHP 1,234.50");
  assert.equal(pdfCellText("km", 10.255), "10.26 km");
  assert.equal(pdfCellText("percent", 0.125), "12.5%");
  assert.equal(pdfCellText("rating", 4.5), "4.50");
  assert.equal(pdfCellText("int", 12345), "12,345");
  assert.equal(pdfCellText("date", "2027-03-02"), "2027-03-02");
  assert.equal(pdfCellText("datetime", new Date("2027-03-01T01:05:00Z")), "2027-03-01 09:05");
  assert.equal(pdfCellText("int", null), "-");
  assert.equal(pdfCellText("text", ""), "-");
});

test("pdfSafeText keeps Latin-1 and WinAnsi punctuation and replaces anything else", () => {
  assert.equal(pdfSafeText("Niño — “ok”"), "Niño — “ok”");
  assert.equal(pdfSafeText("₱ 5 ✓"), "? 5 ?");
  assert.equal(pdfSafeText("a\nb\u0000c"), "a bc");
});
