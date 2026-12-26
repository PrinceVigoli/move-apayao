/** A ride request on a small phone: what is in view without scrolling, and what always is. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CLOSE,
  REQUEST_TEXT,
  REQUEST_TEXT_MAX,
  WIDE,
  fixedHeight,
  middleHeight,
  requestPanelLimit,
  requestSizes,
  tilesShareEvenly,
} from "./request-panel";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const panel = read("../components/RideOfferPanel.tsx");
const part = (source: string, from: string, to: string) => {
  const start = source.indexOf(from);
  assert.ok(start >= 0, from);
  const end = source.indexOf(to, start);
  assert.ok(end > start, to);
  return source.slice(start, end);
};

/** 360x640 dp with a status bar of 24 and a button bar of 48: what is left under Back and SOS. */
const SMALL = { pageHeight: 640, top: 24 + 64, bar: 48 };
const room = (phone: typeof SMALL) => requestPanelLimit(phone) - phone.bar;

test("the request may come up to the Back and SOS buttons, never over them", () => {
  assert.equal(requestPanelLimit({ pageHeight: 640, top: 88 }), 552);
  assert.equal(requestPanelLimit({ pageHeight: 891.4, top: 96 }), 795);
  assert.match(read("../app/trip/[id].tsx"), /const requestLimit = \{ maxHeight: requestPanelLimit\(\{ pageHeight: pageHeight \|\| windowHeight, top: controlsEnd \}\) \};/);
});

test("360x640 at text size 1.3: fare, distances, both places and both answers without scrolling", () => {
  assert.equal(room(SMALL), 504);
  for (const fontScale of [1, 1.15, 1.3]) {
    const sizes = requestSizes({ room: room(SMALL), fontScale });
    // Also when both places need two lines.
    const height = fixedHeight(sizes, fontScale) + middleHeight(sizes, fontScale, 4);
    assert.ok(height <= room(SMALL), `${fontScale}: ${height}`);
  }
});

test("360x640 at text size 2.0: only the middle scrolls, and it shows the fare, the distances and a place", () => {
  const sizes = requestSizes({ room: room(SMALL), fontScale: 2 });
  assert.equal(sizes, CLOSE);
  const shown = room(SMALL) - fixedHeight(sizes, 2);
  assert.ok(shown >= middleHeight(sizes, 2, 1), `${shown}`);
});

test("a taller phone gets more room between the parts", () => {
  assert.equal(requestSizes({ room: 700, fontScale: 1 }), WIDE);
  assert.ok(fixedHeight(WIDE, 1) + middleHeight(WIDE, 1, 4) <= 700);
  // Larger text needs that room itself.
  assert.equal(requestSizes({ room: 560, fontScale: 1.3 }), CLOSE);
});

test("Decline: at least 48 dp high, and clearly further from Accept than the 8 dp before", () => {
  for (const sizes of [CLOSE, WIDE]) assert.ok(sizes.declineGap >= 16);
  const foot = panel.slice(panel.indexOf("</ScrollView>"), panel.indexOf("<BottomSheet"));
  assert.match(part(foot, 'title="Decline"', "/>"), /variant="ghost"\s+size="sm"/);
  assert.match(foot, /\{ marginTop: sizes\.declineGap \}/);
  // Every size of the button is a full target (components/ui/Button.tsx).
  assert.match(read("../components/ui/Button.tsx"), /const height = size === "lg" \? 56 : minTarget;/);
});

test("the title and the seconds stand above the part that scrolls, the answers under it", () => {
  const scrolls = part(panel, "<ScrollView", "</ScrollView>");
  assert.doesNotMatch(scrolls, /OfferTimer|New ride request|<Button/);
  assert.ok(panel.indexOf("<OfferTimer") < panel.indexOf("<ScrollView"));
  const order = ["tiles.fare", "offerPaymentText(", 'label="To pickup"', 'label="Trip"', 'label="Pickup"', 'label="Drop-off"'];
  const at = order.map((mark) => scrolls.indexOf(mark));
  for (const [i, position] of at.entries()) assert.ok(position > (at[i - 1] ?? -1), order[i]);
});

test("the fare is the biggest text at every text size", () => {
  for (const sizes of [CLOSE, WIDE]) {
    for (const fontScale of [1, 1.3, 1.5, 2]) {
      const fare = sizes.fare.fontSize * Math.min(fontScale, sizes.fareMax);
      const others = [
        REQUEST_TEXT.title.fontSize * Math.min(fontScale, REQUEST_TEXT_MAX.title),
        REQUEST_TEXT.distance.fontSize * Math.min(fontScale, REQUEST_TEXT_MAX.tile),
        REQUEST_TEXT.place.fontSize * fontScale,
        REQUEST_TEXT.payment.fontSize * fontScale,
      ];
      assert.ok(fare > Math.max(...others), `${fontScale}`);
    }
  }
});

test("the two distances share the row evenly, unless one is long", () => {
  assert.equal(tilesShareEvenly("1.4 km", "5.6 km"), true);
  assert.equal(tilesShareEvenly("--", "123.4 km"), true);
  assert.equal(tilesShareEvenly("about 1.4 km", "5.6 km"), false);
  assert.equal(tilesShareEvenly("under 0.1 km", "5.6 km"), false);
});

test("the panel is drawn with the numbers that are added up here", () => {
  for (const name of ["title", "label", "distance", "place", "payment"]) {
    assert.ok(panel.includes(`REQUEST_TEXT.${name}`), name);
  }
  for (const max of ["title", "seconds", "tile"]) {
    assert.ok(panel.includes(`maxFontSizeMultiplier={REQUEST_TEXT_MAX.${max}}`), max);
  }
  for (const size of ["top", "ring", "gap", "tilePadding", "placesPadding", "placesGap", "declineGap", "bottom"]) {
    assert.ok(panel.includes(`sizes.${size}`), size);
  }
  assert.match(panel, /style=\{\[styles\.fare, sizes\.fare,/);
  assert.match(panel, /maxFontSizeMultiplier=\{sizes\.fareMax\}/);
  assert.match(panel, /requestSizes\(\{ room: limit - insets\.bottom, fontScale \}\)/);
});
