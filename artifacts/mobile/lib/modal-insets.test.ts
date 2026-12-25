import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { modalInsets } from "./modal-insets";

const screen = { top: 40, right: 0, bottom: 24, left: 0 };

test("a Modal keeps the insets of the screen that opened it", () => {
  // While a Modal is open the app's own insets can fall to 0.
  const none = { top: 0, right: 0, bottom: 0, left: 0 };
  assert.deepEqual(modalInsets(screen, none, 0), screen);
  // The same object: nothing to draw again.
  assert.equal(modalInsets(screen, none, 0), screen);
  assert.equal(modalInsets(screen, { ...screen }, 0), screen);
  // They came late, or grew.
  assert.deepEqual(modalInsets(none, screen, 0), screen);
  // Never known: at least below the clock and the battery.
  assert.deepEqual(modalInsets(none, none, 36), { ...none, top: 36 });
});

test("every Modal in the app reads its insets that way", () => {
  const root = join(import.meta.dirname, "..");
  const modals = ["app", "components"]
    .flatMap((dir) => readdirSync(join(root, dir), { recursive: true, encoding: "utf8" }).map((name) => join(root, dir, name)))
    .filter((file) => file.endsWith(".tsx") && !file.endsWith("ErrorFallback.tsx"))
    .map((file) => ({ file, source: readFileSync(file, "utf8").replace(/\r\n/g, "\n") }))
    .filter(({ source }) => /<Modal\b/.test(source));
  assert.ok(modals.length >= 8, `${modals.length} files`);
  for (const { file, source } of modals) {
    const from = source.indexOf("<Modal");
    const inside = source.slice(from, source.lastIndexOf("</Modal>"));
    // The page's own insets stay `insets`; a Modal's are `useModalInsets()`.
    const name = /(\w+) = useModalInsets\(\)/.exec(source)?.[1];
    for (const [, used] of inside.matchAll(/\b(\w*[iI]nsets)\.(?:top|bottom)/g)) assert.equal(used, name, file);
  }
});

test("the shared sheet and the documents inside the agree-again page do it too", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(read("../components/ui/BottomSheet.tsx"), /const insets = useModalInsets\(\);/);
  assert.match(read("../components/ReconsentGate.tsx"), /<Modal[\s\S]*?<SafeAreaInsetsContext\.Provider value=\{insets\}>\s*\{legalDoc \?/);
});
