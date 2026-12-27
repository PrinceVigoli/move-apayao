import type { Writable } from "node:stream";
import ExcelJS from "exceljs";
import {
  NO_ROWS_TEXT,
  generatedLine,
  headerLines,
  manilaWallClock,
  type CellType,
  type KpiTable,
  type ReportColumn,
  type ReportDocument,
  type ReportSheet,
  type TopTable,
} from "./common";

/**
 * The Excel writer shared by every report (Part 9). It streams the workbook
 * (exceljs WorkbookWriter): each row is committed as it is written, so a
 * 50,000-row sheet never sits in memory as a whole workbook.
 *
 * Layout: a "Summary" sheet (report name, period, "Generated <Manila time>
 * by <admin>", the notes, the KPI tables, then the "top 10" tables), then one
 * sheet per detail sheet with a bold, frozen header row. Dates are real date
 * cells holding Manila wall time; money and km are numbers with a number
 * format.
 */

export interface RenderMeta {
  generatedAt: Date;
  /** The admin's name (or email when there is no name). */
  generatedBy: string;
}

/** Excel's limit on the characters in one cell. */
const MAX_CELL_TEXT = 32_000;
const DEFAULT_WIDTH: Record<CellType, number> = {
  text: 20,
  int: 9,
  number: 11,
  money: 11,
  km: 11,
  percent: 9,
  rating: 8,
  date: 11,
  datetime: 17,
};
const NUM_FMT: Partial<Record<CellType, string>> = {
  int: "#,##0",
  number: "#,##0.00",
  money: "#,##0.00",
  km: "#,##0.000",
  percent: "0.0%",
  rating: "0.00",
  date: "yyyy-mm-dd",
  datetime: "yyyy-mm-dd hh:mm",
};

const columnWidth = (column: ReportColumn): number => column.width ?? DEFAULT_WIDTH[column.type];

/** A cell value as Excel should store it; undefined leaves the cell empty. */
export function excelValue(type: CellType, value: unknown): string | number | Date | undefined {
  if (value == null || value === "") return undefined;
  switch (type) {
    case "datetime": {
      const instant = value instanceof Date ? value : new Date(String(value));
      return Number.isNaN(instant.getTime()) ? undefined : manilaWallClock(instant);
    }
    case "date": {
      if (value instanceof Date) return manilaWallClock(value);
      const day = new Date(`${String(value)}T00:00:00Z`);
      return Number.isNaN(day.getTime()) ? String(value) : day;
    }
    case "text": {
      const text = String(value);
      return text.length > MAX_CELL_TEXT ? `${text.slice(0, MAX_CELL_TEXT)}… (truncated)` : text;
    }
    default:
      return typeof value === "number" ? value : Number.isFinite(Number(value)) ? Number(value) : String(value);
  }
}

function setCell(row: ExcelJS.Row, index: number, type: CellType, value: unknown): void {
  const cell = row.getCell(index);
  const v = excelValue(type, value);
  if (v === undefined) return;
  cell.value = v;
  const fmt = NUM_FMT[type];
  if (!fmt) return;
  // A word among numbers stands under them, not at the other side of the column.
  if (typeof v === "string") cell.alignment = { horizontal: "right" };
  else cell.numFmt = fmt;
}

function writeKpiTable(ws: ExcelJS.Worksheet, table: KpiTable): void {
  if (table.title) {
    const title = ws.addRow([table.title]);
    title.font = { bold: true };
    title.commit();
  }
  const header = ws.addRow(["", ...table.columns]);
  header.font = { bold: true };
  header.commit();
  for (const kpi of table.rows) {
    const row = ws.addRow([kpi.label]);
    kpi.values.forEach((value, i) => setCell(row, i + 2, typeof value === "string" ? "text" : kpi.type, value));
    row.commit();
  }
  ws.addRow([]).commit();
}

function writeTopTable(ws: ExcelJS.Worksheet, table: TopTable): void {
  const title = ws.addRow([table.title]);
  title.font = { bold: true };
  title.commit();
  if (table.rows.length === 0) {
    ws.addRow([NO_ROWS_TEXT]).commit();
  } else {
    const header = ws.addRow(table.columns.map((c) => c.header));
    header.font = { bold: true };
    header.commit();
    for (const data of table.rows) {
      const row = ws.addRow([]);
      table.columns.forEach((c, i) => setCell(row, i + 1, c.type, data[c.key]));
      // The first column is the label, also when it is a date.
      row.getCell(1).alignment = { horizontal: "left" };
      row.commit();
    }
  }
  ws.addRow([]).commit();
}

/** Labels first, then the values: wide enough for the "top 10" tables, which share the columns. */
function summaryWidths(doc: ReportDocument): number[] {
  const count = Math.max(2, ...doc.kpiTables.map((t) => t.columns.length + 1), ...doc.tops.map((t) => t.columns.length));
  return Array.from({ length: count }, (_, i) =>
    i === 0 ? 44 : Math.max(16, ...doc.tops.map((t) => (t.columns[i] ? columnWidth(t.columns[i]) : 0))),
  );
}

function writeSummary(wb: ExcelJS.stream.xlsx.WorkbookWriter, doc: ReportDocument, meta: RenderMeta): void {
  const ws = wb.addWorksheet("Summary");
  ws.columns = summaryWidths(doc).map((width) => ({ width }));
  const title = ws.addRow([`MOVE Apayao — ${doc.title}`]);
  title.font = { bold: true, size: 14 };
  title.commit();
  // "Municipality: <name>" (a municipal admin's report, Part 14), then the period.
  for (const line of headerLines(doc)) ws.addRow([line]).commit();
  ws.addRow([generatedLine(meta.generatedAt, meta.generatedBy)]).commit();
  ws.addRow([]).commit();
  for (const note of doc.notes) {
    const row = ws.addRow([note]);
    row.font = { italic: true };
    row.commit();
  }
  if (doc.notes.length) ws.addRow([]).commit();
  for (const table of doc.kpiTables) writeKpiTable(ws, table);
  for (const top of doc.tops) writeTopTable(ws, top);
  ws.commit();
}

function writeSheet(wb: ExcelJS.stream.xlsx.WorkbookWriter, sheet: ReportSheet): void {
  const ws = wb.addWorksheet(sheet.name, { views: [{ state: "frozen", xSplit: 0, ySplit: 1 }] });
  ws.columns = sheet.columns.map((c) => ({ width: columnWidth(c) }));
  const header = ws.addRow(sheet.columns.map((c) => c.header));
  header.font = { bold: true };
  header.commit();
  for (const data of sheet.rows) {
    const row = ws.addRow([]);
    sheet.columns.forEach((c, i) => setCell(row, i + 1, c.type, data[c.key]));
    row.commit();
  }
  ws.commit();
}

/** Streams the workbook to `out` and ends it. */
export async function writeReportXlsx(doc: ReportDocument, meta: RenderMeta, out: Writable): Promise<void> {
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useStyles: true, useSharedStrings: false });
  wb.creator = "MOVE Apayao";
  wb.created = meta.generatedAt;
  writeSummary(wb, doc, meta);
  for (const sheet of doc.sheets) writeSheet(wb, sheet);
  await wb.commit();
}
