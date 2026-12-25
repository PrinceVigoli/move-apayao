/**
 * What a screen reader calls a button. Without an accessibilityLabel Android
 * puts the texts inside it together, and an icon is a text too: a sign nobody
 * can say, then the word (", Home"; F23).
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import ts from "typescript";

const ROOT = join(import.meta.dirname, "..");
const PRESSABLES = new Set(["Pressable", "TapOnce", "TouchableOpacity"]);
const ICONS = new Set(["Feather", "MaterialCommunityIcons", "Icon"]);

type Tag = ts.JsxElement | ts.JsxSelfClosingElement;
const isTag = (node: ts.Node): node is Tag => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node);
const opening = (tag: Tag) => (ts.isJsxElement(tag) ? tag.openingElement : tag);
const nameOf = (tag: Tag) => opening(tag).tagName.getText();
const attribute = (tag: Tag, name: string) =>
  opening(tag).attributes.properties.find((one) => ts.isJsxAttribute(one) && one.name.getText() === name)?.getText();

function tagsIn(node: ts.Node): Tag[] {
  const found: Tag[] = [];
  const visit = (child: ts.Node) => {
    if (isTag(child)) found.push(child);
    ts.forEachChild(child, visit);
  };
  ts.forEachChild(node, visit);
  return found;
}

function pages(): { file: string; tags: Tag[] }[] {
  return ["app", "components"].flatMap((folder) =>
    readdirSync(join(ROOT, folder), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx"))
      .map((file) => {
        const path = join(ROOT, folder, file);
        const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
        return { file: relative(ROOT, path), tags: tagsIn(source) };
      }),
  );
}

test("a button or a group with an icon has a name of its own", () => {
  const nameless: string[] = [];
  let seen = 0;
  for (const { file, tags } of pages()) {
    for (const tag of tags) {
      const accessible = attribute(tag, "accessible");
      if (accessible === "accessible={false}" || !(accessible || PRESSABLES.has(nameOf(tag)))) continue;
      if (!tagsIn(tag).some((child) => ICONS.has(nameOf(child)))) continue;
      seen += 1;
      if (!attribute(tag, "accessibilityLabel")) {
        const { line } = tag.getSourceFile().getLineAndCharacterOfPosition(tag.getStart());
        nameless.push(`${file}:${line + 1}`);
      }
    }
  }
  assert.ok(seen > 20, String(seen));
  assert.deepEqual(nameless, []);
});

test("the tabs say their word only", () => {
  const layout = readFileSync(join(ROOT, "app/(tabs)/_layout.tsx"), "utf8");
  const tabs = layout.match(/<Tabs\.Screen\b/g)!.length;
  assert.equal(tabs, 5);
  // The same words twice: on the tab, and for the screen reader.
  const named = [...layout.matchAll(/title: (.+),\s+tabBarAccessibilityLabel: (.+),/g)];
  assert.equal(named.length, tabs);
  for (const [, title, spoken] of named) assert.equal(spoken, title);
});
