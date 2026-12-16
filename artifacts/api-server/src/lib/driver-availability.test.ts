import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { shiftTransition } from "./driver-availability";

const offline = { onShift: false, available: false, queued: false };

test("shiftTransition: start puts an eligible driver on shift and in dispatch", () => {
  assert.deepEqual(shiftTransition(offline, { type: "start", eligible: true }), {
    state: { onShift: true, available: true, queued: false },
    closeQueue: false,
    geo: "add",
  });
});

test("shiftTransition: start for an ineligible driver is on shift but not dispatchable", () => {
  assert.deepEqual(shiftTransition(offline, { type: "start", eligible: false }), {
    state: { onShift: true, available: false, queued: false },
    closeQueue: false,
    geo: "remove",
  });
});

test("shiftTransition: start keeps an existing queue place (restore, double tap)", () => {
  const queued = { onShift: true, available: true, queued: true };
  assert.equal(shiftTransition(queued, { type: "start", eligible: true }).state.queued, true);
  assert.equal(shiftTransition(queued, { type: "start", eligible: true }).closeQueue, false);
});

test("shiftTransition: end clears everything and closes the queue entry (C3)", () => {
  const queued = { onShift: true, available: true, queued: true };
  assert.deepEqual(shiftTransition(queued, { type: "end" }), {
    state: offline,
    closeQueue: true,
    geo: "remove",
  });
});

test("shiftTransition: end when already offline is a no-op apart from geo cleanup", () => {
  assert.deepEqual(shiftTransition(offline, { type: "end" }), {
    state: offline,
    closeQueue: false,
    geo: "remove",
  });
});

/* ---------- static check: one writer of is_on_shift (C3, rule 12) ---------- */

const SRC = fileURLToPath(new URL("..", import.meta.url));
const ALLOWED = `lib${sep}driver-availability.ts`;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

test("no file except lib/driver-availability.ts writes isOnShift in a .set(", () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const rel = relative(SRC, file);
    if (rel === ALLOWED) continue;
    const text = readFileSync(file, "utf8");
    // Every Drizzle `.set({ … })` call's argument text, up to the matching
    // parenthesis. (Map#set(key, value) does not open with a brace.)
    for (const match of text.matchAll(/\.set\(\s*\{/g)) {
      const i = match.index!;
      let depth = 0;
      let j = i + 4;
      for (; j < text.length; j++) {
        if (text[j] === "(") depth++;
        else if (text[j] === ")" && --depth === 0) break;
      }
      if (/\bisOnShift\s*:/.test(text.slice(i, j))) offenders.push(rel);
    }
    // Raw SQL writes of the column count as well.
    if (/is_on_shift\s*=/.test(text)) offenders.push(rel);
  }
  assert.deepEqual([...new Set(offenders)], []);
});
