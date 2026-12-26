/** The panel of a trip (release 2, drawings 2a and 3c): what stands where, and what is in sight without scrolling. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const page = readFileSync(new URL("../app/trip/[id].tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const panel = page.slice(page.indexOf("ref={panelScroll}"), page.indexOf("<FinishTripSheet"));
const scroll = panel.slice(0, panel.indexOf("</ScrollView>"));
const foot = panel.slice(panel.indexOf("</ScrollView>"));
/** From `from` to the next `to`. */
const part = (source: string, from: string, to: string) => {
  const start = source.indexOf(from);
  assert.ok(start >= 0, from);
  return source.slice(start, source.indexOf(to, start));
};
const inOrder = (source: string, marks: string[]) => {
  const at = marks.map((mark) => source.indexOf(mark));
  for (const [i, position] of at.entries()) assert.ok(position > (at[i - 1] ?? -1), marks[i]);
};

test("from the top: title, passenger, the no-show at the pickup, places, tiles, trip number, cancel", () => {
  inOrder(scroll, [
    "styles.header",
    "Wait for your passenger",
    "styles.passengerRow",
    "{atPickup && stageButton(secondAction, false)}",
    "styles.detailsCard",
    "styles.statsRow",
    "Trip #{trip.id}",
    'title="Cancel trip"',
  ]);
  assert.match(page, /const atPickup = secondAction === "no_show";/);
  // The stage's main button stays in the fixed foot.
  assert.match(foot, /stageButton\(mainAction, true\)/);
});

test("the passenger's row: the first letter, the name, people and cash, then message and call", () => {
  const row = part(scroll, "styles.passengerRow", "{atPickup &&");
  inOrder(row, [
    "driverGreeting(passengerName).initial",
    "{passengerName}",
    "{breakAtDot(texts.passenger)}",
    'name="message-circle"',
    'name="phone"',
  ]);
  assert.match(page, /const passengerName = data\?\.passenger\?\.fullName \?\? "MOVE passenger";/);
  // The letter is a picture of the name: not read aloud.
  assert.match(row, /importantForAccessibility="no-hide-descendants"/);
  assert.match(row, /accessibilityLabel=\{texts\.passengerA11y\}/);
  // The chat as from the wide button, with the same words aloud and the number on the button.
  assert.match(row, /\{showChat && \(\s*<Pressable\s+onPress=\{openChat\}\s+accessibilityRole="button"\s+accessibilityLabel=\{chatLabel\}/);
  assert.match(row, /name="message-circle"[^>]*\/>\s*\{unreadBadge\}/);
  // No phone number: only the message button.
  assert.match(row, /\{!!passengerPhone && \(\s*<Pressable\s+accessibilityRole="button"\s+accessibilityLabel="Call passenger"/);
  assert.match(page, /circleAction: \{\s*width: minTarget,\s*height: minTarget,/);
});

test("message and call stand beside the name only while the trip runs", () => {
  const running = part(scroll, "{isRunning && (", "\n            )}");
  inOrder(running, ["styles.passengerRow", "onPress={openChat}", 'accessibilityLabel="Call passenger"', "`tel:${passengerPhone}`"]);
  // A done or cancelled trip has no way to call.
  assert.doesNotMatch(panel.replace(running, ""), /styles\.passengerRow|Call passenger|tel:/);
});

test("the wide chat button is for ended trips only, with the same words", () => {
  assert.equal(page.match(/\{chatButton\}|&& chatButton\b/g)?.length, 1);
  assert.match(scroll, /\{!isRunning && chatButton\}/);
  assert.match(page, /const isRunning = isAccepted \|\| isArrived \|\| isActive;/);
  const button = part(page, "const chatButton =", "const stageButton =");
  assert.match(button, /accessibilityLabel=\{chatLabel\}/);
  assert.match(button, /\{unreadBadge\}/);
  assert.match(page, /const chatTitle = chatLive \? "Message your passenger" : "View chat";/);
  assert.match(page, /`\$\{chatTitle\}, \$\{chatUnread\} unread message\$\{chatUnread === 1 \? "" : "s"\}`/);
});

test("the tiles are TRIP and FARE; the trip number is a small line under them", () => {
  const tiles = part(scroll, "<StatRow", "</StatRow>");
  assert.equal(tiles.match(/<StatTile/g)?.length, 2);
  assert.match(tiles, /label="Fare"\s+value=\{texts\.fare\}\s+accessibilityLabel=\{texts\.fareA11y\}/);
  assert.doesNotMatch(page, /Payment/);
  assert.match(page, /tripNumber: \{ \.\.\.typography\.caption/);
});

test("the other second buttons stay above Cancel trip, with every rule they had", () => {
  assert.match(
    scroll,
    /\{secondAction !== "none" && !atPickup && \(\s*<View style=\{styles\.secondAction\}>\{stageButton\(secondAction, false\)\}<\/View>\s*\)\}\s*\{\(isAccepted \|\| isArrived\) && \(\s*<Button\s+title="Cancel trip"/,
  );
  assert.match(page, /disabled=\{noShow\.kind !== "ready" \|\| cancelPending\}/);
  assert.match(scroll, /disabled=\{!canCancel\}/);
});

test("the panel's height follows what is measured; offers and ended trips keep theirs", () => {
  assert.match(
    page,
    /const sheetHeight = isRunning\s*\? \{ maxHeight: tripPanelHeight\(\{ pageHeight, top: controlsEnd, footHeight, passengerEnd, placesEnd \}\) \}\s*: \[styles\.endedSheet, panelLimit\];/,
  );
  // Up to 70 %, and never over the Back and SOS buttons (lib/map-region.ts).
  assert.match(page, /const controlsEnd = insets\.top \+ TOP_CONTROLS;/);
  assert.match(page, /const panelLimit = \{ maxHeight: tripPanelLimit\(\{ pageHeight, top: controlsEnd \}\) \};/);
  // The first panel is the offer's (lib/request-panel.ts), the second is the trip's.
  const panels = [...page.matchAll(/style=\{\[styles\.sheet, \{[^}]*\}, (\w+)\]\}/g)].map((panel) => panel[1]);
  assert.deepEqual(panels, ["requestLimit", "sheetHeight"]);
  assert.match(scroll, /<View onLayout=\{\(e\) => setPassengerEnd\(bottomOf\(e\)\)\} style=\{styles\.passenger\}>/);
  assert.match(scroll, /<Card onLayout=\{\(e\) => setPlacesEnd\(bottomOf\(e\)\)\} style=\{styles\.detailsCard\}>/);
  assert.match(foot, /onLayout=\{\(e\) => setFootHeight\(e\.nativeEvent\.layout\.height\)\}/);
  assert.doesNotMatch(part(page, "\n  sheet: {", "\n  },"), /[mM]axHeight/, "in one place only");
  // A short ended trip still reaches up to the map (52 % of the page).
  assert.match(page, /endedSheet: \{ minHeight: "50%" \}/);
  // The countdown keeps its width, so no digit moves the words to a new line and the panel with them.
  assert.match(page, /hintText: \{[^}]*fontVariant: \["tabular-nums"\]/);
});

test("large text: the two buttons go under the name and the tiles under each other, so no word or number breaks", () => {
  assert.match(page, /style=\{\[styles\.passengerText, \{ flexBasis: 100 \* fontScale \}\]\}/);
  assert.match(page, /passengerRow: \{[^}]*flexWrap: "wrap"/);
  assert.match(page, /const tileStyle = \[styles\.statTile, \{ flexBasis: 130 \* fontScale \}\];/);
  assert.equal(scroll.match(/style=\{tileStyle\}/g)?.length, 2);
});

test("a new stage starts at the top of the panel", () => {
  assert.match(page, /panelScroll\.current\?\.scrollTo\(\{ y: 0, animated: false \}\);\s*\}, \[trip\?\.status\]\);/);
});
