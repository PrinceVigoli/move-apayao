import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const sheet = read("../components/ui/BottomSheet.tsx");
const trip = read("../app/trip/[id].tsx");
/** The sheet with `mark` in it: its foot, and everything else. */
const parts = (source: string, mark: string) => {
  const at = source.indexOf(mark);
  assert.ok(at > 0, mark);
  const text = source.slice(source.lastIndexOf("<BottomSheet", at), source.indexOf("</BottomSheet>", at));
  const foot = /footer=\{\s*<>[\s\S]*?\n\s*<\/>\s*\}/.exec(text)?.[0] ?? "";
  return { foot, rest: text.replace(foot, "") };
};

test("the buttons of a long sheet stay in view under the part that scrolls", () => {
  assert.match(sheet, /footer\?: React\.ReactNode;/);
  const body = sheet.slice(sheet.indexOf("const body = "), sheet.indexOf("const sheet = "));
  assert.ok(body.includes("<ScrollView") && !/\{footer\}/.test(body), "the foot is not in the part that scrolls");
  assert.match(
    sheet,
    /\{body\}\s*\{footer \? \(\s*<View style=\{\[styles\.footer, \{ borderTopColor: colors\.border, gap: gap \|\| space\.md \}\]\}>\{footer\}<\/View>\s*\) : null\}/,
  );
  // Its line goes from edge to edge, as on the trip page.
  assert.match(sheet, /footer: \{\s*borderTopWidth: 1,\s*marginHorizontal: -space\.xl,\s*paddingHorizontal: space\.xl,\s*paddingTop: space\.md,\s*\}/);
});

test("the sheet keeps its last button above the phone's bar, also with the keyboard open", () => {
  // The room for the keyboard is one bar less because of it (keyboard-room.test.ts).
  assert.match(sheet, /const insets = useModalInsets\(\);/);
  assert.match(
    sheet,
    /style=\{\[\s*styles\.sheet,\s*\{[^}]*\bpaddingBottom: insets\.bottom \+ space\.lg,\s*\},\s*\]\}\s*>\s*\{body\}\s*\{footer \?/,
  );
});

test("the driver sees the button that cancels the trip while choosing a reason, and right above it why it is grey", () => {
  // Eight reasons fill the sheet on every phone.
  const { foot, rest } = parts(trip, "visible={inFront && cancelVisible && !isCancelled}");
  assert.match(foot, /title="Cancel trip"[\s\S]*title="Keep trip"/);
  // With the keyboard open nothing under the text field is in view.
  assert.match(foot, /!!cancelReason && \(\s*<Text\s[^>]*>\s*\{cancelReady\.message\}\s*<\/Text>\s*\)\}\s*<Button\s+title="Cancel trip"/);
  assert.doesNotMatch(rest, /<Button\b|cancelReady/);
  // The button says the same aloud. Without a message no reason is chosen yet (driverCancelReady).
  assert.match(foot, /accessibilityHint=\{cancelReady\.ok \? undefined : \(cancelReady\.message \?\? "Choose a reason first"\)\}/);
});

test("the driver sees the buttons of the rating at every text size", () => {
  // With the largest text the tags alone are longer than a small phone.
  const { foot, rest } = parts(trip, "visible={inFront && rateVisible}");
  assert.match(foot, /title="Submit rating" onPress=\{submitPassengerRating\}[\s\S]*title="Skip"/);
  assert.doesNotMatch(rest, /<Button\b/);
  assert.match(rest, /styles\.starsRow[\s\S]*PASSENGER_RATING_TAGS\.map/);
});

test("the text field for another reason moves into view when it appears", () => {
  // It appears under the last reason, below the fold.
  assert.match(parts(trip, "visible={inFront && cancelVisible && !isCancelled}").rest, /showEnd=\{cancelReason === "other" && canCancel\}/);
  assert.match(sheet, /<ScrollView\s+\{\.\.\.useShowEnd\(showEnd\)\}|const end = useShowEnd\(showEnd\);[\s\S]*<ScrollView\s+\{\.\.\.end\}/);
  const hook = read("../hooks/useShowEnd.ts");
  assert.match(hook, /if \(open && !was\.current\) ref\.current\?\.scrollToEnd\(\{ animated: true \}\);\s*was\.current = open;/);
});

test("the chosen days and their two buttons stay in view under a month of six weeks", () => {
  const { foot, rest } = parts(read("../components/PeriodPicker.tsx"), 'title="Custom range"');
  assert.match(foot, /\{summary\}[\s\S]*title="Cancel"[\s\S]*title="Apply"/);
  assert.match(rest, /monthGrid\(month\.y, month\.m\)/);
  assert.doesNotMatch(rest, /<Button\b|\{summary\}/);
});
