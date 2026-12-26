import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import ExcelJS from "exceljs";
import { LEGACY_DEFAULT_FARE_POLICY } from "./fare";
import { buildEjeepExport, buildTrikeExport, EXPORT_FOOTER, type TrikeExportTrip } from "./trip-export";
import { totalLines, tripExportReportDocument, writeTripExport } from "./trip-export-render";

const generatedAt = new Date("2027-03-10T16:30:00Z");
const driver = { name: "Juan Dela Cruz", plate: "ABC 123" };
const range = { from: "2027-03-01", to: "2027-03-11" };

function trip(id: number, over: Partial<TrikeExportTrip> = {}): TrikeExportTrip {
  return {
    id,
    completedAt: new Date(`2027-03-0${(id % 9) + 1}T02:00:00Z`),
    terminalName: null,
    pickupLat: 18.3012345,
    pickupLon: 121.3712345,
    dropoffLat: 18.2456789,
    dropoffLon: 121.4123456,
    distanceKm: 3,
    pickupLegKm: null,
    travelledKm: 3.2,
    travelledKmSource: "gps",
    passengerCount: 2,
    fareAmount: 74,
    rating: id % 2 ? 5 : null,
    policy: LEGACY_DEFAULT_FARE_POLICY,
    ...over,
  };
}

async function bytes(write: (out: PassThrough) => Promise<void>): Promise<Buffer> {
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on("data", (c: Buffer) => chunks.push(c));
  await write(out);
  return Buffer.concat(chunks);
}

async function workbook(doc: Parameters<typeof writeTripExport>[1]) {
  const file = await bytes((out) => writeTripExport("xlsx", doc, out));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(file as unknown as ArrayBuffer);
  return wb;
}

const cellTexts = (ws: ExcelJS.Worksheet): string[] => {
  const texts: string[] = [];
  ws.eachRow((row) => row.eachCell((cell) => texts.push(String(cell.value))));
  return texts;
};

test("the Excel file has the header, driver, period, totals and one row per trip", async () => {
  const doc = buildTrikeExport({ driver, range, trips: [trip(1), trip(2)], walkUps: [], generatedAt });
  const wb = await workbook(doc);
  const summary = cellTexts(wb.getWorksheet("Summary")!);
  assert.ok(summary.includes("MOVE Apayao — Trip history"));
  assert.ok(summary.includes("Driver: Juan Dela Cruz"));
  assert.ok(summary.includes("Plate: ABC 123"));
  assert.ok(summary.some((t) => t.startsWith("Period: 2027-03-01 to 2027-03-11")));
  assert.ok(summary.some((t) => t.startsWith("Generated 2027-03-11 00:30 (Asia/Manila)")));
  assert.ok(summary.includes("Fare total (cash) PHP"));
  assert.ok(summary.includes(EXPORT_FOOTER));
  const sheet = wb.getWorksheet("Trips")!;
  assert.equal(sheet.rowCount, 3); // header + 2 trips
  // No passenger column of any kind.
  const header = cellTexts(sheet).slice(0, doc.columns.length);
  assert.ok(!header.some((h) => /passenger (name|phone|id|ref)/i.test(h)));
});

test("the Excel file has a Rating column for the office only", async () => {
  const input = { driver, range, trips: [trip(1)], walkUps: [], generatedAt };
  const header = async (doc: Parameters<typeof workbook>[0]) => {
    const row = (await workbook(doc)).getWorksheet("Trips")!.getRow(1);
    return Array.from({ length: row.cellCount }, (_, i) => String(row.getCell(i + 1).value));
  };
  const own = await header(buildTrikeExport(input));
  assert.equal(own.at(-1), "Other PHP");
  assert.deepEqual(await header(buildTrikeExport({ ...input, forOffice: true })), [...own, "Rating"]);
});

test("the Excel file says who generated it: the driver by default, the admin when given", async () => {
  const doc = buildTrikeExport({ driver, range, trips: [trip(1)], walkUps: [], generatedAt });
  const byDriver = cellTexts((await workbook(doc)).getWorksheet("Summary")!);
  assert.ok(byDriver.some((t) => t.startsWith("Generated ") && t.endsWith("by Juan Dela Cruz")));

  const file = await bytes((out) => writeTripExport("xlsx", doc, out, "Maria Admin"));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(file as unknown as ArrayBuffer);
  const byAdmin = cellTexts(wb.getWorksheet("Summary")!);
  assert.ok(byAdmin.some((t) => t.startsWith("Generated ") && t.endsWith("by Maria Admin")));
  assert.ok(!byAdmin.some((t) => t.startsWith("Generated ") && t.includes("Juan Dela Cruz")));
  // The driver line is still the driver's.
  assert.ok(byAdmin.includes("Driver: Juan Dela Cruz"));
});

test("an empty period still returns a file that says so, in both formats", async () => {
  const doc = buildTrikeExport({ driver, range, trips: [], walkUps: [], generatedAt });
  const wb = await workbook(doc);
  assert.ok(cellTexts(wb.getWorksheet("Summary")!).includes("No trips in this period"));
  const pdf = await bytes((out) => writeTripExport("pdf", doc, out));
  assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.ok(pdf.length > 500);
});

test("the PDF is written for trike and e-jeep, also when the table crosses pages", async () => {
  const many = buildTrikeExport({ driver, range, trips: Array.from({ length: 120 }, (_, i) => trip(i + 1)), walkUps: [], generatedAt });
  const pdf = await bytes((out) => writeTripExport("pdf", many, out));
  assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  const ejeep = buildEjeepExport({
    driver,
    range,
    runs: [{ id: 1, serviceName: "Loop", direction: "to_asc", startedAt: null, endedAt: generatedAt, distanceKm: 5, distanceSource: "gps", places: [] }],
    generatedAt,
  });
  const ejeepPdf = await bytes((out) => writeTripExport("pdf", ejeep, out));
  assert.equal(ejeepPdf.subarray(0, 5).toString("latin1"), "%PDF-");
});

test("totals lines: trips, km, passengers, and the fare total for trike only", () => {
  const trike = buildTrikeExport({ driver, range, trips: [trip(1)], walkUps: [], generatedAt });
  assert.deepEqual(
    totalLines(trike).map((l) => l.label),
    ["Trips", "Distance (measured km)", "Passengers", "Fare total (cash)"],
  );
  assert.equal(totalLines(trike)[3]!.value, "PHP 74.00");
  const ejeep = buildEjeepExport({ driver, range, runs: [], generatedAt });
  assert.deepEqual(
    totalLines(ejeep).map((l) => l.label),
    ["Trips", "Distance (measured km)", "Passengers"],
  );
  assert.deepEqual(tripExportReportDocument(ejeep).kpiTables[0]!.rows.map((r) => r.label), ["Trips", "Distance (measured km)", "Passengers"]);
});
