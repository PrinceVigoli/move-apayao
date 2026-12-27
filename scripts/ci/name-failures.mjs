/**
 * Puts what failed on the page of a GitHub run as short notes. Notes can be
 * read without signing in to GitHub, the full log cannot.
 *
 *   node scripts/ci/name-failures.mjs <log file>
 */
import { readFileSync } from "node:fs";

const MAX_NOTES = 9;
const lines = readFileSync(process.argv[2], "utf8")
  .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "")
  .split(/\r?\n/);

/** pnpm puts "artifacts/driver test: " before each line of a package. */
const parts = lines.map((line) => {
  const found = /^((?:artifacts|lib)\/\S+|scripts) (?:test|build|typecheck): ?(.*)$/.exec(line);
  return found ? { from: found[1], text: found[2] } : { from: "", text: line };
});

const notes = [];
for (const name of new Set(parts.map((p) => p.from))) {
  const own = parts.filter((p) => p.from === name).map((p) => p.text);
  // Node 22 writes TAP into a file: "not ok 12 - name", then the details up to "...".
  own.forEach((text, i) => {
    if (!/^\s*not ok \d+ /.test(text)) return;
    const end = own.findIndex((later, k) => k > i && later.trim() === "...");
    notes.push({ name, text: own.slice(i, Math.min(end < 0 ? i + 30 : end, i + 30)).join("\n") });
  });
  // Newer versions write a list at the end: each begins with "test at <file>:<line>".
  const at = own.findIndex((text) => text.includes("failing tests:"));
  if (at >= 0) {
    for (const block of own.slice(at + 1).join("\n").split(/\n(?=test at )/)) {
      if (block.trim()) notes.push({ name, text: block.trim().split("\n").slice(0, 30).join("\n") });
    }
  }
  const types = own.filter((text) => /error TS\d+/.test(text));
  if (types.length) notes.push({ name, text: types.slice(0, 20).join("\n") });
}
if (notes.length === 0) notes.push({ name: "the last lines", text: lines.slice(-60).join("\n") });

const escape = (text) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
for (const { name, text } of notes.slice(0, MAX_NOTES)) console.log(`::error title=Failed in ${name || "the workspace"}::${escape(text)}`);
if (notes.length > MAX_NOTES) console.log(`::error title=More::${notes.length - MAX_NOTES} more failures, see the log`);
