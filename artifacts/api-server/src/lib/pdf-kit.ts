import type { Writable } from "node:stream";
import PDFDocument from "pdfkit";
import * as pdfkitModule from "pdfkit";
import Helvetica from "pdfkit/standard-fonts/Helvetica";
import HelveticaBold from "pdfkit/standard-fonts/HelveticaBold";
import HelveticaOblique from "pdfkit/standard-fonts/HelveticaOblique";

/**
 * Shared PDF drawing helpers (admin report summaries now; passenger receipts
 * and trip-history exports later). Nothing here knows about reports.
 *
 * Fonts: pdfkit normally reads its standard-font metrics from files inside
 * its package directory. Once the server is bundled into dist/ (and the
 * runtime image holds only dist/) those files are gone, so the metrics are
 * imported as modules, which esbuild inlines, and registered up front. Only
 * the three Helvetica faces are registered; use no other font.
 *
 * Text must be WinAnsi (Latin-1 plus common punctuation) because the
 * standard fonts have no other glyphs: run anything user-supplied through
 * `pdfSafeText`. Money is written "PHP 1,234.50" (the peso sign is not in
 * WinAnsi).
 */

type RegisterStdFonts = (...fonts: { name: string }[]) => void;
const { registerStdFonts } = pdfkitModule as unknown as { registerStdFonts: RegisterStdFonts };
registerStdFonts(Helvetica, HelveticaBold, HelveticaOblique);

export type PdfDoc = InstanceType<typeof PDFDocument>;

export const FONT = "Helvetica";
export const FONT_BOLD = "Helvetica-Bold";
export const FONT_ITALIC = "Helvetica-Oblique";

export const COLOR_TEXT = "#111827";
export const COLOR_MUTED = "#6b7280";
export const COLOR_RULE = "#d1d5db";
export const COLOR_HEADER_BG = "#e5e7eb";
export const COLOR_STRIPE = "#f3f4f6";

/** Longest text drawn in one table cell; a runaway value cannot grow a row without bound. */
const MAX_CELL_CHARS = 200;

// ---------------------------------------------------------------------------
// Text

/** Characters beyond Latin-1 that WinAnsi (the standard fonts) does have. */
const WIN_ANSI_EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");

/** Maps any text to what the standard fonts can draw; other characters become "?". */
export function pdfSafeText(value: unknown): string {
  const text = String(value ?? "").normalize("NFC");
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code === 0x0a || code === 0x09) out += " ";
    else if (code < 0x20 || (code >= 0x7f && code < 0xa0)) continue;
    else if (code <= 0xff || WIN_ANSI_EXTRA.has(ch)) out += ch;
    else out += "?";
  }
  return out;
}

const groupedNumber = (value: number, decimals: number): string =>
  value.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

/** `PHP 1,234.50`, or "-" for a missing amount. */
export function formatPeso(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? "-" : `PHP ${groupedNumber(value, 2)}`;
}

/** A number with thousands separators and a fixed number of decimals, or "-". */
export function formatNumber(value: number | null | undefined, decimals = 0): string {
  return value == null || !Number.isFinite(value) ? "-" : groupedNumber(value, decimals);
}

// ---------------------------------------------------------------------------
// Document

export interface PdfDocumentOptions {
  /** Default A4 portrait. */
  size?: "A4" | "A5" | "A6" | [number, number];
  margin?: number;
  info?: { Title?: string; Author?: string; Subject?: string };
}

/** A new document that keeps its pages in memory until `finishPdf`, so page numbers can be added last. */
export function createPdfDocument(options: PdfDocumentOptions = {}): PdfDoc {
  const margin = options.margin ?? 48;
  const doc = new PDFDocument({
    size: options.size ?? "A4",
    margins: { top: margin, bottom: margin + 12, left: margin, right: margin },
    bufferPages: true,
    info: options.info,
  });
  doc.font(FONT).fontSize(10).fillColor(COLOR_TEXT);
  return doc;
}

export function contentWidth(doc: PdfDoc): number {
  return doc.page.width - doc.page.margins.left - doc.page.margins.right;
}

/** The lowest y a block of content may reach on the current page. */
export function contentBottom(doc: PdfDoc): number {
  return doc.page.height - doc.page.margins.bottom;
}

/** Starts a new page when fewer than `height` points remain. */
export function ensureSpace(doc: PdfDoc, height: number): void {
  if (doc.y + height > contentBottom(doc)) doc.addPage();
}

// ---------------------------------------------------------------------------
// Drawing

export function drawTitle(doc: PdfDoc, title: string, lines: string[] = []): void {
  doc.font(FONT_BOLD).fontSize(18).fillColor(COLOR_TEXT).text(pdfSafeText(title), { width: contentWidth(doc) });
  doc.moveDown(0.3);
  doc.font(FONT).fontSize(9.5).fillColor(COLOR_MUTED);
  for (const line of lines) doc.text(pdfSafeText(line), { width: contentWidth(doc) });
  doc.fillColor(COLOR_TEXT);
  doc.moveDown(0.8);
}

const HEADING_FONT_SIZE = 12;
/** Space under a heading, in lines. */
const HEADING_GAP = 0.4;

export function drawHeading(doc: PdfDoc, heading: string): void {
  ensureSpace(doc, 60);
  doc.font(FONT_BOLD).fontSize(HEADING_FONT_SIZE).fillColor(COLOR_TEXT).text(pdfSafeText(heading), { width: contentWidth(doc) });
  doc.moveDown(HEADING_GAP);
}

function headingHeight(doc: PdfDoc, heading: string): number {
  doc.font(FONT_BOLD).fontSize(HEADING_FONT_SIZE);
  return doc.heightOfString(pdfSafeText(heading), { width: contentWidth(doc) }) + doc.currentLineHeight(true) * HEADING_GAP;
}

export function drawParagraph(doc: PdfDoc, text: string, options: { muted?: boolean; size?: number } = {}): void {
  doc
    .font(FONT)
    .fontSize(options.size ?? 9)
    .fillColor(options.muted ? COLOR_MUTED : COLOR_TEXT)
    .text(pdfSafeText(text), { width: contentWidth(doc) });
  doc.fillColor(COLOR_TEXT);
}

export interface PdfTableColumn {
  header: string;
  /** Relative width; columns share the content width in proportion. */
  weight?: number;
  align?: "left" | "right";
}

const CELL_PAD_X = 4;
const CELL_PAD_Y = 3;
/** Exposed so tests can compute the row pitch. */
export const CELL_PAD_Y_FOR_TESTS = CELL_PAD_Y;
export const TABLE_FONT_SIZE = 8.5;
/** Tables with many columns use smaller text so money and dates stay on one line. */
const WIDE_TABLE_FONT_SIZE = 7.5;
const WIDE_TABLE_COLUMNS = 5;
/** Space after a table, below its closing rule. */
export const TABLE_GAP = 10;

/** The sizes of a table, and its header and rows as the text that is drawn. */
function layOutTable(doc: PdfDoc, columns: PdfTableColumn[], rows: string[][]) {
  const fontSize = columns.length > WIDE_TABLE_COLUMNS ? WIDE_TABLE_FONT_SIZE : TABLE_FONT_SIZE;
  const totalWeight = columns.reduce((sum, c) => sum + (c.weight ?? 1), 0);
  const widths = columns.map((c) => (contentWidth(doc) * (c.weight ?? 1)) / totalWeight);
  const textWidths = widths.map((w) => Math.max(10, w - CELL_PAD_X * 2));

  const rowHeight = (cells: string[], font: string): number => {
    doc.font(font).fontSize(fontSize);
    let tallest = 0;
    cells.forEach((cell, i) => {
      tallest = Math.max(tallest, doc.heightOfString(cell, { width: textWidths[i]! }));
    });
    return tallest + CELL_PAD_Y * 2;
  };

  return {
    fontSize,
    widths,
    textWidths,
    rowHeight,
    headerCells: columns.map((c) => pdfSafeText(c.header)),
    rowCells: rows.map((raw) => columns.map((_, i) => pdfSafeText(raw[i] ?? "").slice(0, MAX_CELL_CHARS))),
  };
}

/**
 * A simple table: bold header row on a grey band, zebra rows, wrapped cells.
 * A table that crosses a page repeats its header. Cells are already text.
 */
export function drawTable(doc: PdfDoc, columns: PdfTableColumn[], rows: string[][]): void {
  if (columns.length === 0) return;
  const left = doc.page.margins.left;
  const { fontSize, widths, textWidths, rowHeight, headerCells, rowCells } = layOutTable(doc, columns, rows);

  const drawRow = (cells: string[], y: number, height: number, font: string, fill: string | null): void => {
    if (fill) doc.save().rect(left, y, contentWidth(doc), height).fill(fill).restore();
    doc.font(font).fontSize(fontSize).fillColor(COLOR_TEXT);
    let x = left;
    cells.forEach((cell, i) => {
      doc.text(cell, x + CELL_PAD_X, y + CELL_PAD_Y, {
        width: textWidths[i]!,
        align: columns[i]!.align ?? "left",
        lineBreak: true,
      });
      x += widths[i]!;
    });
    // doc.text moved y by the wrapped text; the row pitch is exactly its height.
    doc.y = y + height;
  };

  const drawHeader = (): void => {
    const h = rowHeight(headerCells, FONT_BOLD);
    drawRow(headerCells, doc.y, h, FONT_BOLD, COLOR_HEADER_BG);
  };

  ensureSpace(doc, rowHeight(headerCells, FONT_BOLD) + 24);
  drawHeader();
  rowCells.forEach((cells, index) => {
    const h = rowHeight(cells, FONT);
    if (doc.y + h > contentBottom(doc)) {
      doc.addPage();
      drawHeader();
    }
    drawRow(cells, doc.y, h, FONT, index % 2 === 1 ? COLOR_STRIPE : null);
  });
  doc.moveTo(left, doc.y).lineTo(left + contentWidth(doc), doc.y).lineWidth(0.5).strokeColor(COLOR_RULE).stroke();
  doc.x = left;
  doc.y += TABLE_GAP;
  doc.fillColor(COLOR_TEXT);
}

/** A table under its heading. It starts on a new page when it would be cut here and fits on one page. */
export function drawHeadedTable(doc: PdfDoc, heading: string, columns: PdfTableColumn[], rows: string[][]): void {
  const { rowHeight, headerCells, rowCells } = layOutTable(doc, columns, rows);
  const height = rowCells.reduce(
    (sum, cells) => sum + rowHeight(cells, FONT),
    headingHeight(doc, heading) + rowHeight(headerCells, FONT_BOLD),
  );
  if (height <= contentBottom(doc) - doc.page.margins.top) ensureSpace(doc, height);
  drawHeading(doc, heading);
  drawTable(doc, columns, rows);
}

/** Writes "<label>  Page n of N" in the bottom margin of every page. Call once, after all content. */
export function addPageNumbers(doc: PdfDoc, label = ""): void {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const { page } = doc;
    // Text below the bottom margin would start a new page; lift the margin while writing.
    const savedBottom = page.margins.bottom;
    page.margins.bottom = 0;
    const text = `${label ? `${pdfSafeText(label)}   ` : ""}Page ${i - range.start + 1} of ${range.count}`;
    doc
      .font(FONT)
      .fontSize(8)
      .fillColor(COLOR_MUTED)
      .text(text, page.margins.left, page.height - 36, {
        width: page.width - page.margins.left - page.margins.right,
        align: "center",
        lineBreak: false,
      });
    page.margins.bottom = savedBottom;
  }
  doc.fillColor(COLOR_TEXT);
}

// ---------------------------------------------------------------------------
// Output

/** Ends the document and resolves once `out` has taken every byte. */
export function finishPdf(doc: PdfDoc, out: Writable): Promise<void> {
  return new Promise((resolve, reject) => {
    out.once("finish", () => resolve());
    out.once("error", reject);
    doc.once("error", reject);
    doc.pipe(out);
    doc.end();
  });
}
