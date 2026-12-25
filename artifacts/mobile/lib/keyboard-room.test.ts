import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

test("no text field is left without room for the keyboard", () => {
  // Android draws the app behind the keyboard (edge to edge). The keyboard
  // library's view makes the room, on a page and in a Modal.
  const root = join(import.meta.dirname, "..");
  const files = ["app", "components"].flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true, encoding: "utf8" }).map((name) => join(root, dir, name)),
  );
  const pages = files.filter((file) => {
    if (!file.endsWith(".tsx") || /(PremiumField|FormField)\.tsx$/.test(file)) return false;
    return /<(TextInput|PremiumField|FormField)\b/.test(readFileSync(file, "utf8"));
  });
  assert.ok(pages.length >= 11, `${pages.length} files`);
  for (const file of pages) {
    const source = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    assert.match(source, /import \{ [^}]*\bKeyboardAvoidingView\b[^}]* \} from "react-native-keyboard-controller";/, file);
    assert.match(source, /<KeyboardAvoidingView\s[^>]*behavior="padding"/, file);
    // With the keyboard open, a button works at the first tap.
    if (/<Screen\b/.test(source) && !/<Modal\b/.test(source)) assert.match(source, /keyboardShouldPersistTaps: "handled"/, file);
  }
});

test("a page stays where the person scrolled to when the keyboard closes", () => {
  // KeyboardAvoidingView leaves the page alone. The library's own scroll view goes back
  // to where the page was when the field was tapped, unless it is told not to.
  const root = join(import.meta.dirname, "..");
  for (const dir of ["app", "components"]) {
    for (const name of readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })) {
      if (!name.endsWith(".tsx")) continue;
      for (const [tag] of readFileSync(join(root, dir, name), "utf8").matchAll(/<KeyboardAwareScrollView\s[^>]*>/g)) {
        assert.match(tag, /\sdisableScrollOnKeyboardHide\s/, name);
      }
    }
  }
});
