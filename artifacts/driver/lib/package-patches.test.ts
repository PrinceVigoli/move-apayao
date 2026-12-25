/** The changes we keep to packages of others (patches/), and what must know about them. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const ROOT = "../../../";

test("every patch is registered, and the lockfile knows it", () => {
  const workspace = read(`${ROOT}pnpm-workspace.yaml`);
  const locked = read(`${ROOT}pnpm-lock.yaml`).match(/^patchedDependencies:\n((?: {2}.*\n)+)/m)?.[1] ?? "";
  const files = readdirSync(new URL(`${ROOT}patches`, import.meta.url));
  assert.ok(files.includes("react-native-maps@1.20.1.patch"));
  for (const file of files) {
    const name = file.replace(/\.patch$/, "");
    assert.ok(workspace.includes(`  ${name}: patches/${file}\n`), name);
    assert.ok(locked.includes(`  ${name}: `), `${name} in pnpm-lock.yaml`);
  }
});

test("the server image copies every patch before it installs", () => {
  // It copies single files, not the whole repository: a patch left out would stop the deploy.
  const lines = read(`${ROOT}Dockerfile.api-server`).split("\n");
  const patches = lines.indexOf("COPY patches patches");
  assert.ok(patches > 0);
  assert.ok(patches < lines.findIndex((l) => l.startsWith("RUN pnpm install")));
});

test("the installed map library draws a pin in its own size", () => {
  // Without the patch the new architecture cuts every pin off at 100 x 100 pixels.
  const marker = read("../node_modules/react-native-maps/android/src/main/java/com/rnmaps/maps/MapMarker.java");
  const draw = marker.slice(marker.indexOf("private Bitmap createDrawable()"), marker.indexOf("Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)"));
  assert.match(draw, /int width = this\.width > 0 \? this\.width : getWidth\(\) > 0 \? getWidth\(\) : 100;/, "run pnpm install");
  assert.match(draw, /int height = this\.height > 0 \? this\.height : getHeight\(\) > 0 \? getHeight\(\) : 100;/);
});

test("the installed map library opens a bubble only above a pin that asks for one", () => {
  // Without the patch every pin with a title gets one, and the map moves to the pin by itself.
  const map = read("../node_modules/react-native-maps/android/src/main/java/com/rnmaps/maps/MapView.java");
  const press = map.slice(map.indexOf("public boolean onMarkerClick("), map.indexOf("// Return false to open the callout"));
  assert.match(
    press,
    /airMapMarker, "onPress", event\);\s*handleMarkerSelection\(airMapMarker\);[\s\S]*if \(airMapMarker\.getCalloutView\(\) == null\) \{\s*if \("bubble"\.equals\(airMapMarker\.getIdentifier\(\)\)\) marker\.showInfoWindow\(\);\s*return true;\s*\}/,
    "run pnpm install",
  );
  // The word is the one the apps use.
  for (const file of ["../components/PinMarker.tsx", "../../mobile/components/map/AppMap.tsx"]) {
    assert.match(read(file), /const NAME_BUBBLE = "bubble";/, file);
  }
});
