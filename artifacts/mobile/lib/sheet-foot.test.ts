import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const trip = read("../app/trip/[id].tsx");
const reservation = read("../app/reservation/[id].tsx");
const ABOVE_KEYBOARD = /behavior="padding"\s+(\/\/[^\n]*\s+)?keyboardVerticalOffset=\{-insets\.bottom\}/;
/** The pop-up with `mark` in it: its foot, and everything else. */
const parts = (source: string, mark: string) => {
  const at = source.indexOf(mark);
  assert.ok(at > 0, mark);
  const text = source.slice(source.lastIndexOf("<Modal", at), source.indexOf("</Modal>", at));
  const foot = /footer=\{\s*<>[\s\S]*?\n\s*<\/>\s*\}/.exec(text)?.[0] ?? "";
  return { foot, rest: text.replace(foot, "") };
};
const SHEETS = [
  { name: "cancel a ride", source: trip, mark: 'visible={cancelVisible && trip?.status !== "cancelled"}', buttons: ['title={view?.cancelLabel ?? "Cancel ride"}', 'title="Keep my ride"'] },
  { name: "rate a ride", source: trip, mark: "visible={rateVisible}", buttons: ['title="Submit rating"', 'title="Not now"'] },
  { name: "cancel a reservation", source: reservation, mark: 'visible={cancelOpen && ticket?.status !== "cancelled"}', buttons: ['title="Cancel reservation"', 'title="Keep reservation"'] },
];

test("the buttons of a long sheet stay in view under the part that scrolls", () => {
  const sheet = read("../components/ui/BottomSheet.tsx");
  assert.match(sheet, /footer\?: React\.ReactNode;/);
  assert.match(sheet, /\{children\}\s*\{footer \? <View style=\{\[styles\.footer, \{ borderTopColor: colors\.border \}\]\}>\{footer\}<\/View> : null\}/);
  // Its line goes from edge to edge.
  assert.match(sheet, /marginHorizontal: -spacing\.lg,\s*paddingHorizontal: spacing\.lg,/);
  for (const { name, source, mark, buttons } of SHEETS) {
    const { foot, rest } = parts(source, mark);
    for (const button of buttons) assert.ok(foot.includes(button), `${name}: ${button}`);
    assert.doesNotMatch(rest, /<Button\b/, name);
    // The foot keeps clear of the phone's bar, so nothing else has to.
    assert.doesNotMatch(rest, /paddingBottom: sheetInsets/, name);
  }
});

test("the sheet keeps its last button above the phone's bar, also with the keyboard open", () => {
  // The room for the keyboard is one bar less because of it (the next test).
  assert.match(read("../components/ui/BottomSheet.tsx"), /style=\{\[\s*styles\.sheet,\s*\{[^}]*\bpaddingBottom: insets\.bottom \+ spacing\.md,\s*\},/);
});

test("with the keyboard open the foot stands right above it, with room for the text", () => {
  // The keyboard's height has the phone's bar in it, and the foot keeps clear of that bar already.
  for (const { name, source, mark } of SHEETS) {
    assert.match(parts(source, mark).rest, /<KeyboardAvoidingView style=\{\{ flex: 1 \}\} behavior="padding" keyboardVerticalOffset=\{-sheetInsets\.bottom\}>/, name);
  }
  // On a small phone a title that stays would leave no room for the comment.
  assert.match(parts(trip, "visible={rateVisible}").rest, /<ScrollView[\s\S]*Rate your trip[\s\S]*<StarRating/);
});

test("the text field for another reason moves into view when it appears", () => {
  // It appears under the last reason, below the fold.
  assert.match(trip, /const cancelEnd = useShowEnd\(cancelReason === "other"\);/);
  assert.match(reservation, /const cancelEnd = useShowEnd\(reason === "other"\);/);
  for (const { name, source, mark } of SHEETS.filter((s) => s.name.startsWith("cancel"))) {
    assert.match(parts(source, mark).rest, /<ScrollView\s+\{\.\.\.cancelEnd\}/, name);
  }
  assert.match(read("../hooks/useShowEnd.ts"), /if \(open && !was\.current\) ref\.current\?\.scrollToEnd\(\{ animated: true \}\);\s*was\.current = open;/);
});

test("why the ride cannot be cancelled yet stands right above the grey button, and is spoken with it", () => {
  const { foot, rest } = parts(trip, SHEETS[0].mark);
  // Under the text field it is behind the foot while the keyboard is open.
  // The limit keeps it on one line, so a short phone has room for the typed line.
  assert.match(foot, /maxFontSizeMultiplier=\{1\.1\}[^>]*>\s*\{cancelReady\.message\}\s*<\/AppText>\s*\)\}\s*<Button\s+title=\{view\?\.cancelLabel \?\? "Cancel ride"\}/);
  assert.doesNotMatch(rest, /cancelReady/);
  assert.match(foot, /accessibilityHint=\{cancelReady\.ok \? undefined : \(cancelReady\.message \?\? "Choose a reason first"\)\}/);
});

test("the rating page that cannot be closed shows its button, and what is wrong with it", () => {
  const prompt = read("../components/RequiredRatingPrompt.tsx");
  const after = prompt.slice(prompt.indexOf("</ScrollView>"), prompt.indexOf("</Modal>"));
  assert.match(after, /<View style=\{\[styles\.foot,[^>]*paddingBottom: insets\.bottom \+ spacing\.md \}\]\}>[\s\S]*\{error\}[\s\S]*title="Submit rating"/);
  assert.match(prompt, ABOVE_KEYBOARD);
});

test("a report and feedback can be sent from every place on their page", () => {
  const screen = read("../components/ui/Screen.tsx");
  assert.match(screen, /<\/ScrollView>\s*\{footer \? \(\s*<View\s+style=\{\[\s*styles\.footer,\s*\{[^}]*paddingBottom: insets\.bottom \+ spacing\.sm[^}]*\},\s*\]\}\s*>\s*\{footer\}\s*<\/View>\s*\) : null\}/);
  for (const [file, button] of [["report", "Send report"], ["feedback", "Send feedback"]]) {
    const page = read(`../app/${file}.tsx`);
    const foot = /footer=\{([\s\S]*?)\n        \}\n/.exec(page)?.[1] ?? "";
    assert.ok(foot.includes(`title="${button}"`), file);
    assert.equal(page.split("<Button").length, 2, file);
    assert.match(page, ABOVE_KEYBOARD, file);
  }
  // Why the report cannot go yet is said beside the button.
  assert.match(/footer=\{([\s\S]*?)\n        \}\n/.exec(read("../app/report.tsx"))?.[1] ?? "", /\{missing\}[\s\S]*title="Send report"/);
  // So is why feedback cannot go yet, and only there. The button says it too.
  const feedback = read("../app/feedback.tsx");
  assert.match(/footer=\{([\s\S]*?)\n        \}\n/.exec(feedback)?.[1] ?? "", /At least 10 characters · \{[^}]*\}\/2,000<\/AppText>\s*<Button\s+title="Send feedback"[\s\S]*disabled=\{tooShort\}\s+accessibilityHint=\{tooShort \? "At least 10 characters" : undefined\}/);
  assert.equal(feedback.split("At least 10 characters ·").length, 2);
});
