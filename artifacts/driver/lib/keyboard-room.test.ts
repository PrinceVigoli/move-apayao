import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("a sheet goes up above the keyboard, on Android too", () => {
  // Android draws the app behind the keyboard (edge to edge), and the keyboard
  // library stops every Modal from getting smaller. Its own view makes the room.
  const sheet = read("../components/ui/BottomSheet.tsx");
  assert.match(sheet, /import \{ KeyboardAvoidingView \} from "react-native-keyboard-controller";/);
  assert.match(sheet, /<Modal[^>]*>\s*(\{\/\*[^*]*\*\/\}\s*)?<KeyboardAvoidingView style=\{styles\.flex\} behavior="padding" keyboardVerticalOffset=\{-insets\.bottom\}>/);
  // Every sheet, so none with a text field can forget to ask for it.
  assert.doesNotMatch(sheet, /keyboardAvoiding\b|Platform/);
  // What does not fit in the room that is left is reached by scrolling.
  assert.match(sheet, /scroll = true/);
  assert.match(sheet, /maxHeight: "92%"/);
});

test("the pages with a text field make room for the keyboard, on Android too", () => {
  const scroll = read("../components/ui/FormScrollView.tsx");
  assert.match(scroll, /import \{ KeyboardAwareScrollView \} from "react-native-keyboard-controller";/);
  assert.match(scroll, /bottomOffset=\{ROOM_BELOW_FIELD\}/);
  assert.match(scroll, /keyboardShouldPersistTaps="handled"/);
});

test("a form page stays where the driver scrolled to when the keyboard closes", () => {
  // The library goes back to where the page was when the field was tapped, unless it is told not to.
  const scroll = read("../components/ui/FormScrollView.tsx");
  assert.match(scroll, /<KeyboardAwareScrollView\s[^>]*\sdisableScrollOnKeyboardHide\s[^>]*\{\.\.\.props\}\s*\/>/);
});

test("the chat's message field stands right above the keyboard", () => {
  // The keyboard is measured from the lower edge of the screen, so the phone's
  // bar is part of it. The page keeps room for that bar too: one of the two is enough.
  const chat = readFileSync(new URL("../app/trip/[id]/chat.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(chat, /<KeyboardAvoidingView style=\{\{ flex: 1 \}\} behavior="padding" keyboardVerticalOffset=\{-insets\.bottom\}>/);
  assert.match(chat, /styles\.composerWrap, \{ paddingBottom: insets\.bottom \+ 8,/);
  // Without a message field it is the last line of the chat that keeps clear of the bar.
  assert.match(chat, /composer\.mode === "closed" && <View style=\{\{ height: insets\.bottom \}\} \/>/);
  // The room it makes is never less than none, not even for a keyboard lower than the bar.
  const library = readFileSync(
    new URL("../node_modules/react-native-keyboard-controller/src/components/KeyboardAvoidingView/index.tsx", import.meta.url),
    "utf8",
  );
  assert.match(library, /heightWhenOpened\.value - keyboardVerticalOffset;\s*return Math\.max\([^;]* - keyboardY, 0\);/);
});

test("the driver's message field is one line high while it is empty", () => {
  const chat = read("../app/trip/[id]/chat.tsx");
  assert.match(chat, /movingLocked \? "Pull over to type" : composer\.canType \? "Write a message" : "Messaging unavailable"/);
  // Read aloud, it still says to whom.
  assert.match(chat, /accessibilityLabel="Message to your passenger"/);
});

test("no text field is left without room for the keyboard", () => {
  const root = join(import.meta.dirname, "..");
  const files = ["app", "components"].flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true, encoding: "utf8" }).map((name) => join(root, dir, name)),
  );
  const pages = files.filter((file) => {
    if (!file.endsWith(".tsx") || file.endsWith("PremiumField.tsx")) return false;
    return /<(TextInput|PremiumField)\b/.test(readFileSync(file, "utf8"));
  });
  assert.ok(pages.length >= 7, `${pages.length} files`);
  for (const file of pages) {
    const source = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    assert.match(source, /<(BottomSheet|FormScrollView)\b|<KeyboardAvoidingView style=\{\{ flex: 1 \}\} behavior="padding"[^>]*>/, file);
    // React Native's own view does nothing on Android without a behaviour.
    assert.doesNotMatch(source, /KeyboardAvoidingView,[\s\S]*from "react-native";/, file);
    assert.doesNotMatch(source, /behavior=\{Platform\.OS/, file);
  }
});
