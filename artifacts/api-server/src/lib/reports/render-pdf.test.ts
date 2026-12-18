import assert from "node:assert/strict";
import { Writable } from "node:stream";
import test from "node:test";
import { pdfSafeText } from "../pdf-kit";
import { REPORT_KEYS } from "./index";
import type { ReportDocument } from "./common";
import { pdfCellText, writeReportPdf } from "./render-pdf";
import { summarizeTrips, tripsDocument } from "./trips";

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
  const doc = tripsDocument({ period: { from: "2027-03-01", to: "2027-03-07" }, rows: [], totalRows: 0, truncated: false, summary: summarizeTrips([]) });
  const pdf = await render(doc);
  assert.equal(pdf.subarray(0, 4).toString("latin1"), "%PDF");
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
