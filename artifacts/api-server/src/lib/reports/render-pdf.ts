import type { Writable } from "node:stream";
import {
  addPageNumbers,
  createPdfDocument,
  drawHeadedTable,
  drawHeading,
  drawParagraph,
  drawTitle,
  finishPdf,
  formatNumber,
  formatPeso,
  type PdfTableColumn,
} from "../pdf-kit";
import {
  NO_ROWS_TEXT,
  formatManilaDateTime,
  generatedLine,
  headerLines,
  periodLine,
  type CellType,
  type ReportColumn,
  type ReportDocument,
} from "./common";
import type { RenderMeta } from "./render-xlsx";

/**
 * The PDF writer shared by every report (Part 9): a printable A4 portrait
 * summary, text only. Title "MOVE Apayao — <Report name>", the period and
 * generated lines, the notes, the KPI tables, then the report's top-10
 * tables, with page numbers in the footer. A table that fits on a page is
 * never cut in two. The detail sheets are not in the PDF; it says so and
 * points to the Excel download.
 */

/** A cell as text, in the same units the Excel writer uses. */
export function pdfCellText(type: CellType, value: unknown): string {
  if (value == null || value === "") return "-";
  switch (type) {
    case "datetime": {
      const instant = value instanceof Date ? value : new Date(String(value));
      return Number.isNaN(instant.getTime()) ? "-" : formatManilaDateTime(instant);
    }
    case "date":
      return value instanceof Date ? value.toISOString().slice(0, 10) : String(value);
    case "text":
      return String(value);
    default: {
      const n = typeof value === "number" ? value : Number(value);
      if (!Number.isFinite(n)) return String(value);
      switch (type) {
        case "money":
          return formatPeso(n);
        case "km":
          return `${formatNumber(n, 2)} km`;
        case "percent":
          return `${formatNumber(n * 100, 1)}%`;
        case "rating":
          return formatNumber(n, 2);
        case "number":
          return formatNumber(n, 2);
        default:
          return formatNumber(n, 0);
      }
    }
  }
}

const isNumeric = (type: CellType): boolean => type !== "text" && type !== "date" && type !== "datetime";

function topColumns(columns: ReportColumn[]): PdfTableColumn[] {
  return columns.map((c) => ({
    header: c.header,
    // Text gets the most room; money and datetimes need enough to stay on one line.
    weight: c.type === "text" ? 3 : c.type === "money" || c.type === "datetime" ? 1.8 : 1,
    align: isNumeric(c.type) ? "right" : "left",
  }));
}

/** Writes the report as a PDF to `out` and resolves when the last byte is written. */
export async function writeReportPdf(doc: ReportDocument, meta: RenderMeta, out: Writable): Promise<void> {
  const title = `MOVE Apayao — ${doc.title}`;
  const pdf = createPdfDocument({ info: { Title: title, Author: "MOVE Apayao", Subject: periodLine(doc.period) } });

  // "Municipality: <name>" (a municipal admin's report, Part 14), the period, the generated line.
  drawTitle(pdf, title, [...headerLines(doc), generatedLine(meta.generatedAt, meta.generatedBy)]);

  for (const note of doc.notes) drawParagraph(pdf, note, { muted: true, size: 8.5 });
  if (doc.notes.length > 0) pdf.moveDown(0.8);

  for (const table of doc.kpiTables) {
    const columns: PdfTableColumn[] = [
      { header: "Figure", weight: 1.6 },
      ...table.columns.map((header): PdfTableColumn => ({ header, weight: 1, align: "right" })),
    ];
    drawHeadedTable(
      pdf,
      table.title ?? "Key figures",
      columns,
      table.rows.map((row) => [row.label, ...table.columns.map((_, i) => pdfCellText(row.type, row.values[i]))]),
    );
  }

  for (const top of doc.tops) {
    if (top.rows.length === 0) {
      drawHeading(pdf, top.title);
      drawParagraph(pdf, NO_ROWS_TEXT, { muted: true });
      pdf.moveDown(0.8);
      continue;
    }
    drawHeadedTable(
      pdf,
      top.title,
      topColumns(top.columns),
      top.rows.map((row) => top.columns.map((c) => pdfCellText(c.type, row[c.key]))),
    );
  }

  if (doc.sheets.length > 0) {
    drawParagraph(pdf, "This PDF is a summary. The full rows are in the Excel download of the same report.", { muted: true, size: 8.5 });
  }

  addPageNumbers(pdf, title);
  await finishPdf(pdf, out);
}
