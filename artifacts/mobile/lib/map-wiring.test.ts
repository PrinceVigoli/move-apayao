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
const read = (path: string) => readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n");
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
  assert.match(map, /The map did not load\./);
});

test("a new look of a pin is drawn from the same render on, for the times of lib/pin-draw.ts", () => {
  const map = read("components/map/AppMap.tsx");
  assert.match(map, /useEffect\(\(\) => drawPin\(\(draws\) => setDrawn\(\{ look, draws \}\)\), \[look\]\);/);
  // Not one render later: the picture would then be of the old look.
  assert.match(map, /tracksViewChanges=\{drawn\?\.look !== look \|\| drawn\.draws\}/);
});

test("the ride whose card is open gets a ring, lies above the others and is tapped as before", () => {
  const map = read("components/map/AppMap.tsx");
  const pin = map.match(/const vehiclePin = [\s\S]*?\n {2}\};/)?.[0] ?? "";
  assert.match(pin, /const \{ size, disc, line \} = vehiclePinSizes\(look\.size, pin\.selected === true\);/);
  // Another picture: without this it would keep the old one.
  assert.match(pin, /look=\{`[^`]*\$\{pin\.selected === true\}[^`]*`\}/);
  assert.match(pin, /zIndex=\{assigned \? 30 : pin\.selected \? 25 : 20\}/);
  assert.match(pin, /anchor=\{\{ x: 0\.5, y: pinAnchorY\(size, badge !== ""\) \}\}/);
  assert.match(pin, /onPress=\{onPressVehicle \? \(\) => void pressVehicle\(pin\.id\) : undefined\}/);
  // A view that is only sometimes there would take the pin's picture out and put it back.
  assert.match(pin, /<View\s+collapsable=\{false\}\s+style=\{\[styles\.ring, discSize\(size\), pin\.selected && \{ backgroundColor: SELECTED_RING\.fill \}\]\}/);
  assert.match(pin, /style=\{\[styles\.disc, discSize\(disc\), \{ borderWidth: line, backgroundColor: look\.fill \}\]\}/);
});

test("the icon fonts of the pins are loaded before the first screen, and a font that fails does not hold it back", () => {
  const layout = read("app/_layout.tsx");
  const fonts = layout.match(/useFonts\(\{[\s\S]*?\}\)/)?.[0] ?? "";
  assert.match(fonts, /Inter_700Bold,/);
  assert.match(fonts, /\.\.\.Feather\.font,/);
  assert.match(fonts, /\.\.\.MaterialCommunityIcons\.font,/);
  assert.match(layout, /if \(!fontsLoaded && !fontError\) return null;/);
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

test("the driven part of the road and the way ahead are two lines, the way ahead on top", () => {
  const route = read("components/RouteMap.tsx");
  assert.match(route, /const \[driven, ahead\] = splitRoad\(road, drivenMetres\);/);
  assert.match(route, /\{ id: "driven", kind: "driven", coords: driven \}/);
  assert.match(route, /\{ id: "trip", kind: "trip", coords: road\.length >= 2 \? ahead : \[pickup, dropoff\] \}/);
  // The camera still looks at the whole road.
  assert.match(route, /\n {8}road,\n/);
  // On a road driven out and back they lie on each other.
  const map = read("components/map/AppMap.tsx");
  assert.match(map, /const layer = line\.kind === "driven" \? 0 : 1;/);
  assert.match(map, /strokeWidth=\{look\.edgeWidth\}\s+zIndex=\{layer\}/);
  assert.match(map, /lineDashPattern=\{look\.dotted \? \[1, 16\] : undefined\}\s+zIndex=\{layer \+ 1\}/);
});

test("a tap on an arrow is a tap on the map, and nobody hears about arrows", () => {
  // A marker always takes the tap and is read out as "Map Marker"; a polygon does neither.
  const map = read("components/map/AppMap.tsx");
  const arrow = map.match(/<(\w+)\s+key=\{`\$\{line\.id\}-arrow-[\s\S]*?\/>/);
  assert.equal(arrow?.[1], "Polygon");
  assert.match(arrow![0], /coordinates=\{arrowShape\(arrow, metresPerDp\(zoom, arrow\.latitude\)\)\}/);
  assert.doesNotMatch(arrow![0], /onPress|tappable/);
  assert.doesNotMatch(map, /tappable=/);
});

test("arrows keep their size on the screen while the map zooms", () => {
  const map = read("components/map/AppMap.tsx");
  assert.match(map, /onRegionChange=\{hasArrows \? measureZoom : undefined\}/);
  assert.match(map, /onRegionChangeComplete=\{hasArrows \? measureZoom : undefined\}/);
});

test("the words for a map that did not load are not behind the sheet", () => {
  const map = read("components/map/AppMap.tsx");
  const failed = map.match(/\{slow && !ready && \([\s\S]*?<\/View>/)?.[0] ?? "";
  assert.match(failed, /top: padding\.top, bottom: padding\.bottom/);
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
  // Large text or a notice makes the top bars taller: measured, not guessed.
  const booking = read("components/OnDemandBookingScreen.tsx");
  assert.match(booking, /insets=\{\{ top: topBarsBottom, bottom: sheetHeight \}\}/);
  assert.match(booking, /setTopBarsBottom\(layout\.y \+ layout\.height\)/);
});

test("a small stop is a dot without a number", () => {
  const map = read("components/map/AppMap.tsx");
  assert.match(map, /pin\.small \? STOP_SIZE_SMALL/);
});
