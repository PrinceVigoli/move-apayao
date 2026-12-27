/** Signs on the C-trike driver's maps and rows: the pickup is a person, the arrow means "Navigate to …". */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const trip = read("../app/trip/[id].tsx");
const nav = read("../app/trip/[id]/navigate.tsx");
const map = read("../components/RouteMap.tsx");
const offer = read("../components/RideOfferPanel.tsx");

test("the pickup is a person: on its pin and beside the word Pickup", () => {
  const pin = map.slice(map.indexOf("{pickup && ("), map.indexOf("{dropoff && ("));
  assert.match(pin, /<Feather name="user" size=\{14\} color=\{mapStyle\.pickupPin\.icon\} \/>/);
  assert.match(nav, /<Feather name=\{desiredLeg === "to_dropoff" \? "map-pin" : "user"\}/);
  assert.match(offer, /icon="user"\s+color=\{colors\.primaryText\}\s+label="Pickup"/);
  assert.match(
    trip,
    /<Feather name="user" size=\{20\} color=\{colors\.primaryText\} \/>\s*<View style=\{\{ flex: 1 \}\}>\s*<Text[^>]*>\s*Pickup\s*<\/Text>/,
  );
});

test("the arrow is only on the button that navigates", () => {
  assert.equal(trip.match(/"navigation"/g)?.length, 1);
  assert.match(trip, /const navigateIcon = \(\s*<Feather name="navigation"/);
  for (const [file, source] of Object.entries({ map, offer, nav })) assert.doesNotMatch(source, /"navigation"/, file);
});

test("the driver's own vehicle lies over the pickup and the drop-off", () => {
  const pins = (source: string) => [...source.matchAll(/<PinMarker\b[\s\S]*?\n\s*>/g)].map(([pin]) => pin);
  for (const [name, source] of [["Driver", map], ["You", nav]] as const) {
    for (const pin of pins(source)) {
      const own = pin.includes(`accessibilityLabel="${name}"`);
      // The other pins have none, which is 0.
      if (own) assert.match(pin, /\n\s*zIndex=\{1\}\n/, name);
      else assert.doesNotMatch(pin, /zIndex/, pin);
    }
  }
  // It reaches the marker.
  assert.match(read("../components/PinMarker.tsx"), /<Marker\s+\{\.\.\.marker\}/);
});
