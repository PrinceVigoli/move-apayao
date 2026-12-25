import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("a sheet goes up above the keyboard, on Android too", () => {
  // Android draws the app behind the keyboard (edge to edge), and the keyboard
  // library stops every Modal from getting smaller. Its own view makes the room.
  const sheet = read("../components/ui/BottomSheet.tsx");
  assert.match(sheet, /import \{ KeyboardAvoidingView \} from "react-native-keyboard-controller";/);
  assert.match(sheet, /<Modal[^>]*>\s*<KeyboardAvoidingView style=\{styles\.flex\} behavior="padding">/);
  // Every sheet, so none with a text field can forget to ask for it.
  assert.doesNotMatch(sheet, /keyboardAvoiding\b|Platform/);
  // What does not fit in the room that is left is reached by scrolling.
  assert.match(sheet, /scroll = true/);
  assert.match(sheet, /maxHeight: "92%"/);
});
