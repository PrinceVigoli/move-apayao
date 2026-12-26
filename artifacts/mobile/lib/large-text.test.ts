/**
 * The largest text size of a phone is twice the normal one. Words in boxes
 * that cannot grow (three buttons in a row, the tab bar) follow it only as far
 * as they stay whole. Seen on a phone (26 Dec 2026): "Messa ge", "Emergenc",
 * "Driver co nfirmed", and the map's credit behind the round button.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { trackSheetMaxHeight } from "./home-view";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");

/** How far the text with this style follows the phone's text size. */
function limit(source: string, style: string): number {
  const found = new RegExp(`<Text[^>]*?maxFontSizeMultiplier=\\{([\\d.]+)\\}[^>]*?styles\\.${style}\\b`).exec(source);
  assert.ok(found, style);
  return Number(found[1]);
}

/** How wide a word is in the app's own font files, for a text size of 1. */
const WIDE = { Message: 4.41 /* semibold */, Emergency: 5.57 /* bold */, confirmed: 4.9 /* medium */ };
const width = (word: keyof typeof WIDE, fontSize: number, times: number) => WIDE[word] * fontSize * times;

test("the live ride: the three buttons and the three steps on a phone 360 dp wide", () => {
  const page = read("../app/trip/[id]/track.tsx");
  // The page's edges and the gaps, and what the first two buttons keep around their words (14 dp each);
  // the rest is shared 1 : 1 : 1.3.
  const share = (360 - 2 * 18 - 2 * 8 - 2 * 14) / 3.3;
  // Icon and word do not have to fit beside each other in the first two: they go below each other.
  assert.ok(width("Message", 14, limit(page, "actionText")) <= share);
  // The red one does not break: icon, gap and word in one line.
  assert.ok(18 + 6 + width("Emergency", 11, limit(page, "emergencyText")) <= share * 1.3);
  assert.ok(width("confirmed", 12, limit(page, "progressLabel")) <= (360 - 2 * 18) * 0.3);
});

test("the live ride: the driver's message and the three buttons under it stay whole on a phone 360 x 640", () => {
  const page = read("../app/trip/[id]/track.tsx");
  const size = (style: string, name: string) => {
    const found = new RegExp(`\\n  ${style}: \\{[^}]*\\b${name}: ([\\d.]+)`).exec(page)?.[1];
    assert.ok(found, `${style}.${name}`);
    return Number(found);
  };
  const row = (style: string) => size(style, "lineHeight") * limit(page, style);
  // "Ramon: I will stop at the main gate", 16.3 wide, in two lines beside its icon.
  const room = 360 - 2 * size("actions", "paddingHorizontal") - 2 * size("message", "paddingHorizontal") - 18 - size("message", "gap");
  assert.ok(16.3 * size("messageText", "fontSize") * limit(page, "messageText") <= 2 * room * 0.8, String(room));
  const message = 2 * row("messageText") + 2 * size("message", "paddingVertical") + size("message", "marginBottom");
  // Icon, word and the number of unread messages below each other.
  const button =
    18 + row("actionText") + row("badgeText") + 2 * size("peerAction", "rowGap") + 2 * size("peerAction", "paddingVertical");
  // 18 under the buttons, and the phone's own three below that.
  const foot = size("actions", "paddingTop") + message + button + 18 + 48;
  assert.ok(foot <= 640 * 0.45, String(foot));
  // Also under a title of eight lines: the panel then goes over it.
  for (const title of [105, 210, 334, 460]) assert.ok(trackSheetMaxHeight(640, title, foot) >= foot, String(title));
});

test("a word to tap is never wider than its row: it breaks, also beside its check mark", () => {
  const chip = read("../components/ui/ChoiceChip.tsx");
  assert.match(chip, /<View style=\{block \? styles\.blockText : styles\.pillText\}>/);
  assert.match(chip, /\n  pill: \{[^}]*maxWidth: "100%",[^}]*\}/);
  assert.match(chip, /\n  pillText: \{ flexShrink: 1 \}/);
});

test("the tab bar's words and the map's credit", () => {
  assert.match(read("../app/(tabs)/_layout.tsx"), /tabBarLabel: \(props\) => <TabLabel \{\.\.\.props\} \/>/);
  assert.ok(limit(read("../app/(tabs)/_layout.tsx"), "tabLabel") <= 1.3);
  assert.ok(limit(read("../components/map/AppMap.tsx"), "credit") <= 1.2);
});
