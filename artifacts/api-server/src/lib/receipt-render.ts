import type { Writable } from "node:stream";
import {
  COLOR_MUTED,
  COLOR_RULE,
  FONT,
  FONT_BOLD,
  contentWidth,
  createPdfDocument,
  ensureSpace,
  finishPdf,
  formatNumber,
  formatPeso,
  pdfSafeText,
  type PdfDoc,
} from "./pdf-kit";
import type { Receipt } from "./receipt";

/**
 * The receipt PDF (Part 20): one A6 portrait page drawn from the same JSON the
 * app shows. Plain text and a rule, no seals or official styling. The label
 * column is fixed and short, so labels never wrap, and long values wrap in
 * their own column. The passenger's name is printed; no phone or email exists
 * on a receipt to print.
 */

const MARGIN = 20;
const LABEL_WIDTH = 78;
const GAP = 6;
/** A runaway address cannot push the receipt onto a second page. */
const MAX_VALUE_CHARS = 90;

const text = (value: string | null | undefined, fallback = "—"): string =>
  pdfSafeText(value && value.trim() ? value.trim() : fallback).slice(0, MAX_VALUE_CHARS);

/** "C-trike", as in the apps: the receipt's JSON holds "C-Trike", the word of the reports. */
const vehicleWord = (label: string | null): string | null =>
  label?.replace(/^([CE])-(Trike|Jeep)$/, (word) => word[0] + word.slice(1).toLowerCase()) ?? null;

function rule(doc: PdfDoc): void {
  const y = doc.y + 3;
  doc.moveTo(MARGIN, y).lineTo(MARGIN + contentWidth(doc), y).lineWidth(0.5).strokeColor(COLOR_RULE).stroke();
  doc.x = MARGIN;
  doc.y = y + 7;
}

/** A muted label on the left, the value on the right; the row is as tall as its wrapped value. */
function row(doc: PdfDoc, label: string, value: string, options: { bold?: boolean; size?: number } = {}): void {
  const size = options.size ?? 8.5;
  const valueWidth = contentWidth(doc) - LABEL_WIDTH - GAP;
  doc.font(options.bold ? FONT_BOLD : FONT).fontSize(size);
  const height = Math.max(doc.heightOfString(value, { width: valueWidth }), doc.heightOfString(label, { width: LABEL_WIDTH }));
  ensureSpace(doc, height + 4);
  const y = doc.y;
  doc.font(FONT).fontSize(size).fillColor(COLOR_MUTED).text(label, MARGIN, y, { width: LABEL_WIDTH, lineBreak: false });
  doc
    .font(options.bold ? FONT_BOLD : FONT)
    .fontSize(size)
    .fillColor("#111827")
    .text(value, MARGIN + LABEL_WIDTH + GAP, y, { width: valueWidth });
  doc.x = MARGIN;
  doc.y = y + height + 4;
}

/** A fare line: the label on the left, the amount right-aligned. */
function amountRow(doc: PdfDoc, label: string, amount: string, bold = false): void {
  const size = bold ? 10 : 8.5;
  ensureSpace(doc, size + 6);
  const y = doc.y;
  const font = bold ? FONT_BOLD : FONT;
  doc.font(font).fontSize(size).fillColor("#111827");
  doc.text(label, MARGIN, y, { width: contentWidth(doc) - 90, lineBreak: false });
  doc.text(amount, MARGIN + contentWidth(doc) - 90, y, { width: 90, align: "right", lineBreak: false });
  doc.x = MARGIN;
  doc.y = y + size + 5;
}

function drawHeader(doc: PdfDoc, title: string, number: string): void {
  doc.font(FONT_BOLD).fontSize(15).fillColor("#111827").text("MOVE Apayao", MARGIN, MARGIN, { width: contentWidth(doc) });
  doc.font(FONT).fontSize(10).fillColor(COLOR_MUTED).text(title, { width: contentWidth(doc) });
  doc.moveDown(0.4);
  doc.font(FONT_BOLD).fontSize(11).fillColor("#111827").text(number, { width: contentWidth(doc) });
  doc.x = MARGIN;
  rule(doc);
}

function drawFooter(doc: PdfDoc, footer: string): void {
  rule(doc);
  doc.font(FONT).fontSize(7.5).fillColor(COLOR_MUTED).text(pdfSafeText(footer), MARGIN, doc.y, { width: contentWidth(doc) });
}

/** Draws one receipt. Exposed so tests can inspect the document before it is closed. */
export function drawReceipt(doc: PdfDoc, receipt: Receipt): void {
  if (receipt.kind === "trip") {
    drawHeader(doc, "Trip receipt", receipt.number);
    row(doc, "Passenger", text(receipt.passengerName));
    row(doc, "Pickup time", text(receipt.pickupAtManila));
    row(doc, "Drop-off time", text(receipt.dropoffAtManila));
    row(doc, "Pickup", text(receipt.pickupLabel));
    row(doc, "Drop-off", text(receipt.dropoffLabel));
    row(doc, "Distance", receipt.distanceKm == null ? "—" : `${formatNumber(receipt.distanceKm, 2)} km`);
    row(doc, "Passengers", formatNumber(receipt.passengers));
    row(doc, "Driver", text(receipt.driver.name));
    row(doc, "Plate", text(receipt.driver.plate));
    row(doc, "Vehicle", text(vehicleWord(receipt.driver.vehicleClass)));
    rule(doc);
    for (const line of receipt.fare.lines) amountRow(doc, pdfSafeText(line.label), formatPeso(line.amount));
    amountRow(doc, receipt.fare.totalLabel, receipt.fare.total == null ? "—" : formatPeso(receipt.fare.total), true);
    drawFooter(doc, receipt.footer);
    return;
  }
  drawHeader(doc, "E-jeep reservation receipt", receipt.number);
  row(doc, "Passenger", text(receipt.passengerName));
  row(doc, "Loop", text(`${receipt.loopName} (${receipt.directionLabel})`));
  // The whole trip's, not those at the passenger's own stops below.
  row(doc, "Trip date", text(receipt.runDate));
  row(doc, "Trip start", text(receipt.departureAtManila));
  row(doc, "Trip end", text(receipt.arrivalAtManila));
  row(doc, "Boarding stop", text(receipt.boardingStop));
  row(doc, "Drop-off stop", text(receipt.dropoffStop));
  row(doc, "Driver", text(receipt.driver.name));
  row(doc, "Unit", text(receipt.driver.unit));
  rule(doc);
  amountRow(doc, pdfSafeText(receipt.fareNote), "");
  drawFooter(doc, receipt.footer);
}

/** Streams the receipt as a one-page A6 PDF. */
export async function writeReceiptPdf(receipt: Receipt, out: Writable): Promise<void> {
  const doc = createPdfDocument({
    size: "A6",
    margin: MARGIN,
    info: { Title: `Trip receipt ${receipt.number}`, Author: "MOVE Apayao", Subject: "Trip receipt" },
  });
  drawReceipt(doc, receipt);
  await finishPdf(doc, out);
}
