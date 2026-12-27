import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const page = read("../components/CoverageMap.tsx");
const palette = read("../../../mobile/constants/colors.ts");

test("a route has the same colour on the website as in the passenger app", () => {
  const ejeep = /\bwarning: "(#\w{6})"/.exec(palette)?.[1];
  const etrike = /\binfo: \{ bg: "#\w{6}", fg: "(#\w{6})" \}/.exec(palette)?.[1];
  assert.ok(ejeep && etrike);
  assert.ok(page.includes(`ejeep: { color: "${ejeep}"`), `e-jeep ${ejeep}`);
  assert.ok(page.includes(`etrike: { color: "${etrike}"`), `e-trike ${etrike}`);
});

test("every line has an edge, so it can be seen on the satellite picture", () => {
  assert.match(page, /strokeColor=\{COVERAGE_LINE_STYLE\[layer\.kind\]\.edge\}[\s\S]*strokeColor=\{COVERAGE_LINE_STYLE\[layer\.kind\]\.color\}/);
});
