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
  // RouteMap moves onto AppMap in the next task.
  assert.deepEqual(importers.filter((path) => path !== "components/RouteMap.tsx"), ["components/map/AppMap.tsx"]);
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
