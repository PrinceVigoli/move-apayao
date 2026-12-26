import assert from "node:assert/strict";
import test from "node:test";
import {
  CELL_PAD_Y_FOR_TESTS,
  FONT,
  TABLE_FONT_SIZE,
  TABLE_GAP,
  contentBottom,
  createPdfDocument,
  drawHeadedTable,
  drawTable,
} from "./pdf-kit";

const columns = [{ header: "Name", weight: 3 }, { header: "Trips", align: "right" as const }];
const rowsOf = (count: number) => Array.from({ length: count }, (_, i) => [`Row ${i}`, String(i)]);

function tableHeight(rowCount: number): { height: number; pages: number } {
  const doc = createPdfDocument();
  const startY = doc.y;
  drawTable(doc, columns, rowsOf(rowCount));
  return { height: doc.y - startY, pages: doc.bufferedPageRange().count };
}

test("drawTable: each row advances y by exactly its height, once", () => {
  const doc = createPdfDocument();
  doc.font(FONT).fontSize(TABLE_FONT_SIZE);
  const rowHeight = doc.heightOfString("Row 0", { width: 100 }) + CELL_PAD_Y_FOR_TESTS * 2;
  const few = tableHeight(5);
  const many = tableHeight(15);
  assert.equal(few.pages, 1);
  assert.equal(many.pages, 1);
  assert.ok(Math.abs(many.height - few.height - 10 * rowHeight) < 0.001, `${many.height - few.height} vs ${10 * rowHeight}`);
});

test("drawTable: 40 single-line rows fit on one page (rows are not double-height)", () => {
  assert.equal(tableHeight(40).pages, 1);
});

/** Draws a heading and its table from `y` down; `end` is where the table stops. */
function headedTable(rowCount: number, y?: number): { end: number; pages: number } {
  const doc = createPdfDocument();
  if (y != null) doc.y = y;
  drawHeadedTable(doc, "Busiest hours", columns, rowsOf(rowCount));
  return { end: doc.y - TABLE_GAP, pages: doc.bufferedPageRange().count };
}

test("drawHeadedTable: a table that would be cut in two moves to the next page, with its heading", () => {
  const doc = createPdfDocument();
  const top = doc.y;
  const { end } = headedTable(10);
  const height = end - top;
  const lastFit = contentBottom(doc) - height;
  assert.equal(headedTable(10, lastFit - 0.01).pages, 1, "it just fits");
  const moved = headedTable(10, lastFit + 1);
  assert.equal(moved.pages, 2);
  assert.ok(Math.abs(moved.end - end) < 0.001, "all of it is on the new page");
});

test("drawHeadedTable: a table longer than a page starts where it is", () => {
  assert.equal(headedTable(100, 400).pages, 3);
});
