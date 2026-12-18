import type { Writable } from "node:stream";
import {
  addPageNumbers,
  createPdfDocument,
  drawHeading,
  drawParagraph,
  drawTable,
  drawTitle,
  finishPdf,
  formatNumber,
  formatPeso,
  type PdfTableColumn,
} from "./pdf-kit";
import { formatManilaDateTime, periodLine, type KpiTable, type ReportDocument } from "./reports/common";
import { pdfCellText } from "./reports/render-pdf";
import { writeReportXlsx } from "./reports/render-xlsx";
import {
  EXPORT_FOOTER,
  EXPORT_TITLE,
  NO_TRIPS_TEXT,
  type ExportTotals,
  type TripExportDocument,
} from "./trip-export";
import type { ReportFormat } from "./reports/range";

/**
 * Writers for the driver trip history (Part 19). The Excel file reuses the
 * Part 9 workbook writer through a `ReportDocument`; the PDF uses the shared
 * pdf-kit helpers. Both show "MOVE Apayao — Trip history", the driver's name
 * and plate, the period, the generated time (Manila) and the totals.
 * It is a record of the driver's own trips, not an official receipt: no seals
 * and no official styling.
 */

const totalsLabel = (doc: TripExportDocument) => (doc.kind === "ejeep" ? "Runs" : "Trips");

/** The footer totals as label/value text pairs: trips or runs, km, passengers, fare (trike only). */
export function totalLines(doc: TripExportDocument): { label: string; value: string }[] {
  const t: ExportTotals = doc.totals;
  return [
    { label: totalsLabel(doc), value: formatNumber(t.count) },
    { label: "Distance (measured km)", value: `${formatNumber(t.km, 2)} km` },
    { label: "Passengers", value: formatNumber(t.passengers) },
    ...(t.fare == null ? [] : [{ label: "Fare total (cash)", value: formatPeso(t.fare) }]),
  ];
}

function totalsKpi(doc: TripExportDocument): KpiTable {
  const t = doc.totals;
  return {
    title: "Totals",
    columns: ["Total"],
    rows: [
      { label: totalsLabel(doc), type: "int", values: [t.count] },
      { label: "Distance (measured km)", type: "km", values: [t.km] },
      { label: "Passengers", type: "int", values: [t.passengers] },
      ...(t.fare == null ? [] : [{ label: "Fare total (cash) PHP", type: "money" as const, values: [t.fare] }]),
    ],
  };
}

/** The Excel workbook's document: a Summary (header lines and totals) and one detail sheet. */
export function tripExportReportDocument(doc: TripExportDocument): ReportDocument {
  return {
    key: "trip-history",
    title: EXPORT_TITLE,
    period: doc.period,
    notes: [
      `Driver: ${doc.driver.name}`,
      `Plate: ${doc.driver.plate ?? "-"}`,
      ...(doc.empty ? [NO_TRIPS_TEXT] : []),
      EXPORT_FOOTER,
    ],
    kpiTables: [totalsKpi(doc)],
    sheets: [{ name: doc.kind === "ejeep" ? "Runs" : "Trips", columns: doc.columns, rows: doc.rows }],
    tops: [],
  };
}

/**
 * `generatedBy` is who asked for the file: the driver's own name on their own
 * export (the default), the signed-in admin's name on the admin route.
 */
export async function writeTripExportXlsx(
  doc: TripExportDocument,
  out: Writable,
  generatedBy: string = doc.driver.name,
): Promise<void> {
  // "Generated <Manila time> (Asia/Manila) by <who asked for it>".
  await writeReportXlsx(tripExportReportDocument(doc), { generatedAt: doc.generatedAt, generatedBy }, out);
}

/** A4 landscape: the trike table has 13 columns. */
const A4_LANDSCAPE: [number, number] = [841.89, 595.28];

const isNumeric = (type: string): boolean => type !== "text" && type !== "date" && type !== "datetime";

export async function writeTripExportPdf(doc: TripExportDocument, out: Writable): Promise<void> {
  const title = `MOVE Apayao — ${EXPORT_TITLE}`;
  const pdf = createPdfDocument({
    size: doc.kind === "trike" ? A4_LANDSCAPE : "A4",
    info: { Title: title, Author: "MOVE Apayao", Subject: periodLine(doc.period) },
  });

  drawTitle(pdf, title, [
    `Driver: ${doc.driver.name}`,
    `Plate: ${doc.driver.plate ?? "-"}`,
    periodLine(doc.period),
    `Generated ${formatManilaDateTime(doc.generatedAt)} (Asia/Manila)`,
  ]);

  if (doc.empty) {
    drawParagraph(pdf, NO_TRIPS_TEXT, { size: 11 });
    pdf.moveDown(0.8);
  } else {
    const columns: PdfTableColumn[] = doc.columns.map((c) => ({
      header: c.header,
      weight: c.type === "text" ? 2.4 : c.type === "datetime" ? 1.6 : c.type === "money" ? 1.3 : 1,
      align: isNumeric(c.type) ? "right" : "left",
    }));
    drawTable(
      pdf,
      columns,
      doc.rows.map((row) => doc.columns.map((c) => pdfCellText(c.type, row[c.key]))),
    );
  }

  drawHeading(pdf, "Totals");
  drawTable(
    pdf,
    [{ header: "Figure", weight: 2 }, { header: "Total", weight: 1, align: "right" }],
    totalLines(doc).map((l) => [l.label, l.value]),
  );

  // The honest footer on every page, with the page number.
  addPageNumbers(pdf, EXPORT_FOOTER);
  await finishPdf(pdf, out);
}

/** The PDF header has no "by" line, so only the Excel file uses `generatedBy`. */
export function writeTripExport(
  format: ReportFormat,
  doc: TripExportDocument,
  out: Writable,
  generatedBy?: string,
): Promise<void> {
  return format === "pdf" ? writeTripExportPdf(doc, out) : writeTripExportXlsx(doc, out, generatedBy);
}
