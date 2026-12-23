import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Task 7 review fix. Source checks: the screen needs React Native, which
// these node tests cannot load. At large font sizes the c-trike count pill
// must shrink and wrap so Back and History stay on screen.
const screen = readFileSync(
  new URL("../components/OnDemandBookingScreen.tsx", import.meta.url),
  "utf8",
);

test("the count pill can shrink and keeps a gap to the icon buttons", () => {
  const pill = screen.match(/countPill: \{([^}]*)\}/)?.[1] ?? "";
  assert.match(pill, /flexShrink: 1/);
  assert.match(pill, /marginHorizontal: spacing\.xs/);
});

test("the count label wraps inside the pill", () => {
  assert.match(
    screen,
    /<AppText variant="label" style=\{\{ flexShrink: 1 \}\}>\s*\{ctrikeNearbyLabel\(availableCount\)\}/,
  );
});
