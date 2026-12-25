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
  assert.match(below, /<\/View>\s*<OfflineBanner status=\{bannerStatus\} onHeight=\{setBarHeight\} \/>\s*<\/View>/);
});

test("with large text the buttons do not take the page", () => {
  // Three lines hold every message at text size 2 on a phone 360 dp wide.
  assert.match(below, /accessibilityRole="alert" numberOfLines=\{3\}/);
});

test("'Please tick every box' comes with the first box that is not ticked: the button is in view without it", () => {
  assert.match(gate, /const openBox = useOpenBox\(consent, showAge\);/);
  assert.match(gate, /setError\(CONSENT_INCOMPLETE_MESSAGE\);\s*openBox\.show\(bannerStatus === "hidden" \? 0 : barHeight\);\s*return;/);
  assert.match(gate, /<ScrollView\s+\{\.\.\.openBox\.scroll\}/);
  assert.match(scrolls, /<ConsentBlock\s[\s\S]*\sonPlace=\{openBox\.onPlace\}/);
  // Each part of the block says where it stands.
  const block = read("../components/ConsentBlock.tsx");
  assert.match(block, /const place = \(part: ConsentPart\) =>\s*onPlace && \(\(e: LayoutChangeEvent\) => onPlace\(part, e\.nativeEvent\.layout\)\);/);
  assert.match(block, /<View style=\{styles\.wrap\} onLayout=\{place\("block"\)\}>/);
  for (const box of ["terms", "privacy", "age"]) {
    assert.match(block, new RegExp(`checked=\\{value\\.${box}\\}\\s+onLayout=\\{place\\("${box}"\\)\\}`), box);
  }
  assert.match(block, /<View style=\{styles\.row\} onLayout=\{onLayout\}>/);
  const hook = read("../hooks/useOpenBox.ts");
  // The message takes its room from the page only after the press: it looks again then, from where the page was.
  assert.match(hook, /asked\.current = \{ offset: offset\.current, covered \};\s*look\(\);/);
  assert.match(hook, /visible\.current = e\.nativeEvent\.layout\.height;\s*(\/\/[^\n]*\s*)?look\(\);\s*asked\.current = null;/);
  // It knows where each part and the page stand, and goes to the whole box with its text.
  assert.match(hook, /onPlace: \(part: ConsentPart, layout: LayoutRectangle\) => \{\s*places\.current\[part\] = layout;\s*\},/);
  assert.match(hook, /onScroll: \([^)]*\) => \{\s*offset\.current = e\.nativeEvent\.contentOffset\.y;\s*\},/);
  assert.match(hook, /const top = \(places\.current\.block\?\.y \?\? 0\) \+ row\.y;/);
  assert.match(
    hook,
    /const y = offsetToBox\(\{[^}]*\btop, bottom: top \+ row\.height \}\);\s*if \(y !== null\) view\.current\?\.scrollTo\(\{ y, animated: true \}\);/,
  );
  // Back from the Terms the page is a new one, at its top.
  assert.match(hook, /view\.current = node;\s*offset\.current = 0;\s*asked\.current = null;\s*\}, \[\]\);/);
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
