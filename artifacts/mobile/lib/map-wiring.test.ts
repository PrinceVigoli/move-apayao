import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Source checks: these components need React Native, which node cannot load.
const root = fileURLToPath(new URL("..", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".test.ts") ? [path] : [];
  });
}
const read = (path: string) => readFileSync(join(root, path), "utf8");
const appSources = ["app", "components", "hooks", "lib", "contexts"].flatMap(sources);

test("the map library is imported by the shared map only", () => {
  const importers = appSources
    .filter((path) => /from "react-native-maps"/.test(read(path)))
    .map((path) => relative(".", path).replaceAll("\\", "/"));
  assert.deepEqual(importers, ["components/map/AppMap.tsx"]);
});

test("the shared map is always light", () => {
  const map = read("components/map/AppMap.tsx");
  assert.match(map, /customMapStyle=\{LIGHT_MAP_STYLE\}/);
  assert.match(map, /userInterfaceStyle="light"/);
  assert.match(map, /loadingBackgroundColor=\{MAP_GROUNDS\.base\}/);
  assert.doesNotMatch(map, /mapType=/);
});

test("the shared map frames inside the visible part and stops redrawing pins", () => {
  const map = read("components/map/AppMap.tsx");
  assert.match(map, /mapPadding=\{/);
  assert.match(map, /tracksViewChanges=\{drawnLook !== look\}/);
  assert.match(map, /The map did not load\./);
});

test("RouteMap draws through the shared map, with lime pins in navy", () => {
  const route = read("components/RouteMap.tsx");
  assert.match(route, /<AppMap\b/);
  // White on lime could not be read in the sun (U34).
  for (const source of [route, read("components/map/AppMap.tsx")]) {
    assert.doesNotMatch(source, /color="#fff"/i);
    assert.doesNotMatch(source, /colors\.accent\b/);
  }
});

test("loop lines get direction arrows and stops their numbers", () => {
  const map = read("components/map/AppMap.tsx");
  assert.match(map, /arrowPoints\(line\.coords, ARROW_EVERY_M, ARROW_MAX\)/);
  assert.match(map, /stopNumberText\(pin\)/);
  assert.match(map, /vehicleBadge\(pin\)/);
});

test("screens tell the map what their bars and sheets cover", () => {
  for (const path of ["components/OnDemandBookingScreen.tsx", "app/trip/[id]/track.tsx"]) {
    const source = read(path);
    const map = source.match(/<RouteMap[\s\S]*?\n\s*\/>/)?.[0] ?? "";
    assert.match(map, /insets=\{\{[^}]*bottom: sheetHeight/, path);
    assert.match(source, /setSheetHeight\(e\.nativeEvent\.layout\.height\)/, path);
  }
});
