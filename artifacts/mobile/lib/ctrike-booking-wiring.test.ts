import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Phone test fixes, 2026-12-23. Source checks: these screens need React
// Native, which these node tests cannot load.
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const booking = () => read("../components/OnDemandBookingScreen.tsx");

test("P2: the booking sheet has no pilot banner", () => {
  assert.doesNotMatch(booking(), /Pilot:/);
  assert.doesNotMatch(booking(), /pilotNotice/);
});

test("P6: the C-trike option card uses the map's c-trike icon, not a truck", () => {
  const screen = booking();
  const card = screen.match(/<ListRow[\s\S]*?title="C-trike"/)?.[0] ?? "";
  assert.ok(card, "the C-trike option card is rendered");
  assert.doesNotMatch(card, /icon="truck"/);
  assert.match(card, /<MaterialCommunityIcons\s+name=\{vehicleIconName\(\{ serviceClass: "ctrike" \}\)\}/);
});
