/** The agree page and sign-up: the button and what is wrong are in view, above the phone's bar. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const gate = read("../components/ReconsentGate.tsx");
const scrolls = gate.slice(gate.indexOf("<ScrollView"), gate.indexOf("</ScrollView>"));
const below = gate.slice(gate.indexOf("</ScrollView>"), gate.indexOf("</Modal>"));

test("the buttons of the agree page stand under the part that scrolls, above the phone's bar", () => {
  assert.match(scrolls, /\{RECONSENT_TITLE\}[\s\S]*<ConsentBlock/);
  assert.doesNotMatch(scrolls, /<Button\b|\{error\}|insets\.bottom/);
  assert.match(
    below,
    /^<\/ScrollView>\s*(\{\/\*[^\n]*\*\/\}\s*)?<View style=\{\[styles\.foot, \{ borderTopColor: colors\.border, paddingBottom: insets\.bottom \+ spacing\.md \}\]\}>[\s\S]*\{error\}[\s\S]*title="Agree and continue"[\s\S]*title="Sign out"/,
  );
  assert.match(gate, /foot: \{\s*borderTopWidth: StyleSheet\.hairlineWidth,/);
  // The offline bar lies at the top of the page, over what scrolls.
  assert.match(below, /<\/View>\s*<OfflineBanner status=\{bannerStatus\} \/>\s*<\/View>/);
});

test("with large text the buttons do not take the page", () => {
  // Three lines hold every message at text size 2 on a phone 360 dp wide.
  assert.match(below, /accessibilityRole="alert" numberOfLines=\{3\}/);
});

test("'Please tick every box' comes with the boxes: the button is in view without them", () => {
  assert.match(gate, /<ScrollView\s+ref=\{page\}/);
  assert.match(gate, /setError\(CONSENT_INCOMPLETE_MESSAGE\);\s*page\.current\?\.scrollToEnd\(\{ animated: true \}\);\s*return;/);
});

test("sign-up moves to its message once for each press, with the button right under it", () => {
  const signUp = read("../app/(auth)/signup.tsx");
  assert.match(signUp, /<ScrollView\s+ref=\{page\}/);
  // Pressed again with the same thing missing: a new message in the same place, so the page goes to it again.
  assert.match(signUp, /if \(inFlight\.current\) return;\s*setPress\(\(n\) => n \+ 1\);/);
  // Only then: with large text the message moves a little with every field that is tapped or left.
  // Not to the page's end: over an open keyboard "Sign in" would take the message's place on a small phone.
  assert.match(
    signUp,
    /<View\s+key=\{press\}\s+style=\{styles\.notice\}\s+onLayout=\{\(e\) => \{\s*(\/\/[^\n]*\s+)*if \(shownFor\.current === press\) return;\s*shownFor\.current = press;\s*page\.current\?\.scrollTo\(\{ y: e\.nativeEvent\.layout\.y - spacing\.md, animated: true \}\);\s*\}\}\s*>\s*<InlineNotice tone="error">\{error\}<\/InlineNotice>\s*<\/View>\s*\)\}\s*<Button\s+title="Create account"/,
  );
});
