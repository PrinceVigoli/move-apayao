/** The agree page and sign-up: the button and what is wrong are in view, above the phone's bar. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const gate = read("../components/ReconsentGate.tsx");
const scrolls = gate.slice(gate.indexOf("<ScrollView"), gate.indexOf("</ScrollView>"));
const below = gate.slice(gate.indexOf("</ScrollView>"), gate.indexOf("const styles"));

test("the buttons of the agree page stand under the part that scrolls, above the phone's bar", () => {
  assert.match(scrolls, /\{sos\}[\s\S]*\{RECONSENT_TITLE\}[\s\S]*<ConsentBlock/);
  assert.doesNotMatch(scrolls, /<Button\b|\{error\}|insets\.bottom/);
  assert.match(
    below,
    /^<\/ScrollView>\s*(\{\/\*[^\n]*\*\/\}\s*)?<View style=\{\[styles\.foot, \{ borderTopColor: colors\.border, paddingBottom: insets\.bottom \+ space\.lg \}\]\}>[\s\S]*\{error\}[\s\S]*title="Agree and continue"[\s\S]*title="Sign out"/,
  );
  assert.match(gate, /foot: \{\s*borderTopWidth: StyleSheet\.hairlineWidth,/);
  // The offline bar lies at the top, and the page begins below it: this gate is outside the frame of the screens.
  assert.match(below, /<\/View>\s*<OfflineBanner status=\{bannerStatus\} \/>\s*<\/View>/);
  assert.match(gate, /const barHeight = useSyncExternalStore\(topBanners\.subscribe, topBanners\.height, topBanners\.height\);/);
  assert.match(gate, /paddingTop: insets\.top \+ barHeight \}/);
});

test("with large text the buttons do not take the page", () => {
  // Up to 1.7 three lines hold every message on a phone 360 dp wide, the two of the server too.
  assert.match(below, /<Text[^>]*accessibilityRole="alert"\s+numberOfLines=\{3\}\s+maxFontSizeMultiplier=\{1\.7\}\s*>\s*\{error\}/);
  // It does not fit on one line there.
  assert.match(below, /title="Agree and continue"\s+size="lg"\s+wrap\s/);
});

test("'Please tick every box' comes with the first box that is not ticked: the button is in view without it", () => {
  assert.match(gate, /const openBox = useOpenBox\(consent, showAge\);/);
  assert.match(gate, /setError\(CONSENT_INCOMPLETE_MESSAGE\);\s*openBox\.show\(0\);[^\n]*\s*return;/);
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
  // It knows where each part stands and where the page is; a row's own place counts from the block.
  assert.match(hook, /onPlace: \([^)]*\) => \{\s*places\.current\[part\] = layout;/);
  assert.match(hook, /onScroll: \([^)]*\) => \{\s*offset\.current = e\.nativeEvent\.contentOffset\.y;/);
  assert.match(hook, /const top = \(places\.current\.block\?\.y \?\? 0\) \+ row\.y;/);
  // The whole box, with its text, and the page really moves there.
  assert.match(hook, /bottom: top \+ row\.height \}\);\s*if \(y !== null\) view\.current\?\.scrollTo\(\{ y, animated: true \}\);/);
  // The message takes its room from the page only after the press: it looks again then, from where the page was.
  assert.match(hook, /asked\.current = \{ offset: offset\.current, covered \};\s*look\(\);/);
  assert.match(hook, /visible\.current = e\.nativeEvent\.layout\.height;\s*(\/\/[^\n]*\s*)?look\(\);\s*asked\.current = null;/);
  // Back from the Terms the page is a new one, at its top.
  assert.match(hook, /view\.current = node;\s*offset\.current = 0;\s*asked\.current = null;\s*\}, \[\]\);/);
});

test("sign-up moves to its message and the button under it, on both steps", () => {
  const signUp = read("../app/(auth)/signup.tsx");
  assert.match(signUp, /const end = useShowEnd\(!!error\);/);
  assert.match(signUp, /<FormScrollView\s+\{\.\.\.end\}/);
  // On both steps the message and the button are the last things on the page.
  const steps = [...signUp.matchAll(/\{error && \(\s*<Notice tone="error" style=\{styles\.error\}>\s*\{error\}\s*<\/Notice>\s*\)\}\s*<Button\s[^>]*?title="([^"]+)"[\s\S]*?\/>\s*<\/>/g)];
  assert.deepEqual(steps.map((step) => step[1]), ["Continue", "Submit application"]);
});
