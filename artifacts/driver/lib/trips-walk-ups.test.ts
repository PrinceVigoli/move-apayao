/** The trips list holds only rides booked in the app; Earnings counts walk-up rides too. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const page = readFileSync(new URL("../app/(tabs)/trips.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("the C-trike driver reads above the list where the walk-up rides are, also when it is empty", () => {
  assert.match(
    page,
    /<PageTitle\s[\s\S]*?\n {6}\/>\n {6}(\{\/\*[^\n]*\*\/\}\n {6})?\{APP_VARIANT === "trike" && \(\s*<Text style=\{[^\n]*\}>Walk-up rides are under Earnings\.<\/Text>\s*\)\}\n {6}\{trips\.length > 0 \? \(/,
  );
});
