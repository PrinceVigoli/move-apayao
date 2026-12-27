import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import ExcelJS from "exceljs";
import type { ReportDocument } from "./common";
import { writeReportXlsx } from "./render-xlsx";

const doc: ReportDocument = {
  key: "trips",
  title: "Trips and ridership",
  period: { from: "2027-03-01", to: "2027-03-07" },
  notes: ["A note about km."],
  kpiTables: [
    {
      columns: ["E-Trike", "All services"],
      rows: [
        { label: "Total", type: "int", values: [3, 5] },
        { label: "Total recorded fares PHP", type: "money", values: [105.3, null] },
        { label: "No-show (e-jeep)", type: "int", values: [null, 1] },
      ],
    },
    { title: "Second table", columns: ["Value"], rows: [{ label: "Rate", type: "percent", values: [0.125] }] },
  ],
  sheets: [
    {
      name: "Trips",
      columns: [
        { header: "Date and time", key: "at", type: "datetime", width: 17 },
        { header: "Day", key: "day", type: "date" },
        { header: "Reference", key: "reference", type: "text", width: 11 },
        { header: "Fare PHP", key: "fare", type: "money" },
        { header: "Distance km", key: "km", type: "km" },
        { header: "Note", key: "note", type: "text" },
      ],
      rows: [
        { at: new Date("2027-03-01T01:05:00Z"), day: "2027-03-01", reference: "T-1", fare: 60.5, km: 4.25, note: "=1+1" },
        { at: null, day: null, reference: "T-2", fare: null, km: null, note: "x".repeat(40_000) },
      ],
    },
    { name: "Ratings & comments", columns: [{ header: "Comment", key: "comment", type: "text" }], rows: [] },
  ],
  tops: [],
};

async function render(document: ReportDocument = doc): Promise<ExcelJS.Workbook> {
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise((resolve) => out.on("end", resolve));
  await writeReportXlsx(document, { generatedAt: new Date("2027-03-10T16:30:00Z"), generatedBy: "Office Admin" }, out);
  await done;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.concat(chunks) as unknown as ArrayBuffer);
  return wb;
}

test("Summary of a municipal admin's report: 'Municipality: <name>' right under the title (Part 14)", async () => {
  const ws = (await render({ ...doc, municipality: "Santa Marcela" })).getWorksheet("Summary")!;
  assert.equal(ws.getCell("A1").value, "MOVE Apayao — Trips and ridership");
  assert.equal(ws.getCell("A2").value, "Municipality: Santa Marcela");
  assert.match(String(ws.getCell("A3").value), /2027-03-01 to 2027-03-07/);
  assert.equal(ws.getCell("A4").value, "Generated 2027-03-11 00:30 (Asia/Manila) by Office Admin");
  // A province-wide report (null) keeps the Part 9 layout: no municipality line.
  const province = (await render({ ...doc, municipality: null })).getWorksheet("Summary")!;
  assert.match(String(province.getCell("A2").value), /^Period: /);
});

test("writeReportXlsx: a Summary sheet first, then the detail sheets", async () => {
  const wb = await render();
  assert.deepEqual(wb.worksheets.map((w) => w.name), ["Summary", "Trips", "Ratings & comments"]);
});

test("Summary: report name, period, generated line in Manila time, notes and the KPI tables", async () => {
  const ws = (await render()).getWorksheet("Summary")!;
  assert.equal(ws.getCell("A1").value, "MOVE Apayao — Trips and ridership");
  assert.equal(ws.getCell("A1").font?.bold, true);
  assert.match(String(ws.getCell("A2").value), /2027-03-01 to 2027-03-07/);
  assert.equal(ws.getCell("A3").value, "Generated 2027-03-11 00:30 (Asia/Manila) by Office Admin");
  const texts: unknown[] = [];
  ws.eachRow((row) => texts.push(row.getCell(1).value));
  assert.ok(texts.includes("A note about km."));
  // The KPI header row is bold; values are numbers, blanks stay empty.
  let header: ExcelJS.Row | undefined;
  ws.eachRow((row) => {
    if (row.getCell(2).value === "E-Trike") header = row;
  });
  assert.ok(header);
  assert.equal(header!.getCell(1).font?.bold, true);
  const total = ws.getRow(header!.number + 1);
  assert.equal(total.getCell(1).value, "Total");
  assert.equal(total.getCell(2).value, 3);
  const fares = ws.getRow(header!.number + 2);
  assert.equal(fares.getCell(2).value, 105.3);
  assert.equal(typeof fares.getCell(2).value, "number");
  assert.equal(fares.getCell(3).value, null);
  assert.ok(texts.includes("Second table"));
});

test("Summary: the small tables stand under the key figures, each with its own header", async () => {
  const ws = (
    await render({
      ...doc,
      tops: [
        {
          title: "Busiest days",
          columns: [
            { header: "Date", key: "date", type: "date" },
            { header: "Trips", key: "trips", type: "int" },
          ],
          rows: [{ date: "2027-03-02", trips: 9 }],
        },
        {
          title: "No driver found",
          columns: [
            { header: "Pickup area or terminal", key: "pickup", type: "text" },
            { header: "Requests", key: "requests", type: "int" },
            { header: "Passengers", key: "passengers", type: "int" },
          ],
          rows: [
            { pickup: "Luna Terminal", requests: 4, passengers: 3 },
            { pickup: "Flora Terminal", requests: "few", passengers: "few" },
          ],
        },
        { title: "Busiest hours", columns: [{ header: "Hour", key: "hour", type: "text" }], rows: [] },
      ],
    })
  ).getWorksheet("Summary")!;
  const lines: string[][] = [];
  ws.eachRow({ includeEmpty: true }, (row) => {
    lines.push([1, 2, 3].map((i) => row.getCell(i).value).map((v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? ""))));
  });
  const from = lines.findIndex(([label]) => label === "Rate");
  assert.deepEqual(lines.slice(from + 1), [
    ["", "", ""],
    ["Busiest days", "", ""],
    ["Date", "Trips", ""],
    ["2027-03-02", "9", ""],
    ["", "", ""],
    ["No driver found", "", ""],
    ["Pickup area or terminal", "Requests", "Passengers"],
    ["Luna Terminal", "4", "3"],
    ["Flora Terminal", "few", "few"],
    ["", "", ""],
    ["Busiest hours", "", ""],
    ["No data for this period.", "", ""],
  ]);
  const cell = (label: string, column: number) => ws.getRow(lines.findIndex(([first]) => first === label) + 1).getCell(column);
  for (const bold of ["Busiest days", "Date", "Busiest hours"]) assert.equal(cell(bold, 1).font?.bold, true, bold);
  assert.ok(cell("2027-03-02", 1).value instanceof Date, "a real date");
  assert.equal(cell("Luna Terminal", 2).value, 4);
  assert.equal(cell("Flora Terminal", 2).alignment?.horizontal, "right", "a word in a column of numbers");
});

test("Summary: a small table with more columns than the key figures gets columns wide enough for it", async () => {
  const column = (key: string, type: "text" | "int" | "datetime") => ({ header: key, key, type });
  const columns = [column("plate", "text"), column("kind", "text"), column("started", "datetime"), column("minutes", "int"), column("open", "text")];
  const ws = (await render({ ...doc, tops: [{ title: "Longest tracker outages", columns, rows: [] }] })).getWorksheet("Summary")!;
  assert.deepEqual([1, 2, 3, 4, 5].map((i) => ws.getColumn(i).width), [44, 20, 17, 16, 20]);
  const plain = (await render()).getWorksheet("Summary")!;
  assert.deepEqual([1, 2, 3].map((i) => plain.getColumn(i).width), [44, 16, 16]);
});

test("detail sheets: bold frozen header, widths, real dates and numbers", async () => {
  const ws = (await render()).getWorksheet("Trips")!;
  const header = ws.getRow(1);
  assert.equal(header.getCell(1).value, "Date and time");
  assert.equal(header.getCell(1).font?.bold, true);
  const view = ws.views[0] as ExcelJS.WorksheetViewFrozen;
  assert.equal(view.state, "frozen");
  assert.equal(view.ySplit, 1);
  assert.equal(ws.getColumn(1).width, 17);
  assert.ok((ws.getColumn(6).width ?? 0) > 0);

  const first = ws.getRow(2);
  // Date cells hold Manila wall time (Excel has no time zone).
  const at = first.getCell(1).value;
  assert.ok(at instanceof Date);
  assert.equal((at as Date).toISOString(), "2027-03-01T09:05:00.000Z");
  assert.match(String(first.getCell(1).numFmt), /yyyy-mm-dd hh:mm/);
  const day = first.getCell(2).value;
  assert.ok(day instanceof Date);
  assert.equal((day as Date).toISOString(), "2027-03-01T00:00:00.000Z");
  assert.equal(first.getCell(4).value, 60.5);
  assert.match(String(first.getCell(4).numFmt), /0\.00/);
  assert.equal(first.getCell(5).value, 4.25);
  // Text is text, never a formula.
  assert.equal(first.getCell(6).value, "=1+1");

  const second = ws.getRow(3);
  assert.equal(second.getCell(1).value, null);
  assert.equal(second.getCell(4).value, null);
  // Excel's cell limit is 32,767 characters.
  assert.ok(String(second.getCell(6).value).length <= 32_767);
});

test("an empty detail sheet still has its header", async () => {
  const ws = (await render()).getWorksheet("Ratings & comments")!;
  assert.equal(ws.getRow(1).getCell(1).value, "Comment");
  assert.equal(ws.rowCount, 1);
});
