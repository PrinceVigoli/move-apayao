import assert from "node:assert/strict";
import test from "node:test";
import { CELL_PAD_Y_FOR_TESTS, FONT, TABLE_FONT_SIZE, createPdfDocument, drawTable } from "./pdf-kit";

const columns = [{ header: "Name", weight: 3 }, { header: "Trips", align: "right" as const }];

function tableHeight(rowCount: number): { height: number; pages: number } {
  const doc = createPdfDocument();
  const startY = doc.y;
  drawTable(doc, columns, Array.from({ length: rowCount }, (_, i) => [`Row ${i}`, String(i)]));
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
