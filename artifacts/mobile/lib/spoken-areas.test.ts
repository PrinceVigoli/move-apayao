import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

// Source checks: a screen reader reads a <View accessibilityLiveRegion> only when
// its texts are inside it. React Native puts them beside it, or leaves the view out,
// unless the view has `collapsable={false}` or `accessible`. A <Text> is always a view of its own.
const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8").replaceAll("\r\n", "\n");
const screens = ["app", "components"].flatMap((folder) =>
  readdirSync(new URL(folder, root), { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => `${folder}/${name.replaceAll("\\", "/")}`),
);

/** The opening tags with a spoken area. Of a property in braces only true and false are kept: another tag can stand in there. */
function spoken(source: string): { name: string; tag: string }[] {
  return [...source.matchAll(/<([A-Z][\w.]*)(?=\s)/g)]
    .map((start) => {
      let tag = "";
      let depth = 0;
      let opened = 0;
      for (let i = start.index; i < source.length; i++) {
        const rest = source.slice(i, i + 200);
        const skipped = depth === 0 ? rest.match(/^(?:"[^"]*"|\/\/[^\n]*|\/\*[\s\S]*?\*\/)/)?.[0] : undefined;
        if (skipped) {
          i += skipped.length - 1;
          continue;
        }
        const char = source[i]!;
        if (char === "{" && depth++ === 0) opened = i;
        if (depth === 0) tag += char;
        if (char === "}" && --depth === 0) tag += source.slice(opened, i + 1).match(/^\{(?:true|false)\}$/)?.[0] ?? "{}";
        if (char === ">" && depth === 0) break;
      }
      return { name: start[1]!, tag };
    })
    .filter(({ tag }) => /\saccessibilityLiveRegion=/.test(tag));
}

const isSilent = ({ name, tag }: { name: string; tag: string }) =>
  !/^(App)?Text$/.test(name) && !/\scollapsable=\{false\}/.test(tag) && !/\saccessible(?=[\s>]|=\{true\})/.test(tag);

test("the check itself sees a silent area, also over several lines and after an arrow function", () => {
  const silent = [
    '<View accessibilityLiveRegion="polite">',
    '<View style={styles.a} accessibilityLiveRegion="polite" accessibilityLabel="x">',
    "<View\n  onLayout={(e) => { set(e.nativeEvent.layout.height); }}\n  accessibilityLiveRegion={live}\n>",
    '<Animated.View\n  accessible={false}\n  // accessible\n  accessibilityLiveRegion="polite"\n>',
  ];
  for (const source of silent) assert.equal(spoken(source).filter(isSilent).length, 1, source);
  const heard = [
    '<AppText accessibilityLiveRegion="polite">',
    '<View accessibilityLiveRegion="polite" collapsable={false}>',
    '<View\n  accessible\n  accessibilityLiveRegion="polite"\n>',
  ];
  // The area in another tag's property is counted once.
  heard.push(`<BottomSheet footer={<View pad={1} ${heard[0]!.slice(9, -1)} collapsable={false}>}>`);
  for (const source of heard) assert.deepEqual([spoken(source).length, spoken(source).filter(isSilent).length], [1, 0], source);
});

test("every area that a screen reader reads by itself keeps its texts inside", () => {
  let areas = 0;
  for (const path of screens) {
    const source = read(path);
    const found = spoken(source);
    areas += found.length;
    // None is missed by the reading of the tags.
    assert.equal(found.length, source.match(/\saccessibilityLiveRegion=/g)?.length ?? 0, path);
    assert.deepEqual(found.filter(isSilent).map(({ tag }) => tag), [], path);
  }
  assert.ok(areas > 25, String(areas));
});

/** What stands in the areas of a file. */
const inAreas = (path: string) =>
  [...read(path).matchAll(/<View\b[^>]*\saccessibilityLiveRegion=[^>]*>([\s\S]*?)<\/View>/g)].map(([, inside]) => inside!).join("\n");

test("what changes by itself all the time stands beside the area, so it is not read out again and again", () => {
  // The minutes of the wait.
  const wait = read("components/EtrikeWaitPanel.tsx");
  assert.match(wait, /\{view\.ends\}/);
  assert.doesNotMatch(inAreas("components/EtrikeWaitPanel.tsx"), /view\.ends/);
  // How a wait ended is announced by the page: in the area it would be read twice. "Wait cancelled" is not announced.
  assert.match(inAreas("components/EtrikeWaitPanel.tsx"), /\{!announced && end\}\s*<AppText>\{place \?\? /);
  assert.match(wait, /const announced = view\.state !== "cancelled";/);
  assert.match(wait, /<View>\s*\{announced && end\}\s*<View key="words" /);
  // One area for all three states, also when something stands above it.
  assert.equal(wait.match(/<View key="words" accessibilityLiveRegion="polite" collapsable=\{false\}>/g)?.length, 3);
  // The minutes until the driver is there.
  assert.match(inAreas("app/trip/[id].tsx"), /\{view\.title\}[\s\S]*\{view\.stage !== "accepted" && lines\}/);
  assert.match(read("app/trip/[id].tsx"), /\{view\.stage === "accepted" && lines\}/);
  // The way to the vehicle and its free places.
  const popup = inAreas("components/home/HomePopup.tsx");
  assert.match(popup, /\{title\}/);
  assert.doesNotMatch(popup, /lines/);
  // When the e-jeep was last seen: with a wrong clock that is another minute each minute.
  const track = inAreas("app/reservation/[id]/track.tsx");
  assert.match(track, /\{view\.title\}[\s\S]*\{view\.detail\}/);
  assert.doesNotMatch(track, /view\.seen/);
  assert.match(read("app/reservation/[id]/track.tsx"), /\{view\.seen && <AppText tone="muted">\{view\.seen\}<\/AppText>\}/);
  // The way from the phone's own position, while that still gets better.
  assert.match(
    read("components/RoutePointPicker.tsx"),
    /accessibilityLiveRegion=\{place\?\.source === "gps" \? "none" : "polite"\}/,
  );
  // The button turns for each try to load again.
  const state = inAreas("components/ui/StateView.tsx");
  assert.match(state, /\{title\}[\s\S]*\{body\}/);
  assert.doesNotMatch(state, /children/);
});
