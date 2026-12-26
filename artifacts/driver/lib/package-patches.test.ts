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

test("positions of a driver on duty reach the app without a job of Android", () => {
  // Expo handed over each position with a job. Since Android 16 an app may run about 75 an hour, also beside its
  // foreground service: after six minutes behind another app or the lock screen the driver was off the map, got no
  // ride requests, and an SOS sent no places.
  const consumer = read("../node_modules/expo-location/android/src/main/java/expo/modules/location/taskConsumers/LocationTaskConsumer.kt");
  const report = consumer.slice(consumer.indexOf("private fun maybeReportDeferredLocations()"), consumer.indexOf("private fun stayAwake("));
  assert.match(report, /if \(mService != null\) \{[^}]*executeTaskNow\(context, data\)\s*\} else \{[^}]*taskManagerUtils\.scheduleJob\(context, mTask, data\)\s*\}/, "run pnpm install");
  // By the time since the phone was started: once its clock had been put back, no position was newer for as long.
  assert.match(report, /val timestamp = location\.elapsedRealtimeNanos/);
  assert.doesNotMatch(consumer, /[lL]ocation\.time\b/);
  // The job also kept the processor awake until the task was done.
  assert.match(report, /val wakeLock = stayAwake\(context\)\s*executeTaskWithLocationBundles\(toLocationBundles\(data\)\) \{ wakeLock\?\.release\(\) \}/);
  assert.match(read("../node_modules/expo-location/android/src/main/AndroidManifest.xml"), /android\.permission\.WAKE_LOCK/);
});

test("an app that Android started by itself is not forgotten once the driver opens it", () => {
  // Expo dropped its record two seconds after the last event: no position reached the open app from then on.
  const service = read("../node_modules/expo-task-manager/android/src/main/java/expo/modules/taskManager/TaskService.java");
  assert.doesNotMatch(service, /invalidateApp/, "run pnpm install");
  assert.match(service, /sTaskCallbacks\.remove\(eventId\);/);
});

test("the driver app builds the two repaired Expo packages itself", () => {
  // They come with ready-made libraries: Gradle takes those, and a patch of the source does nothing, unless asked.
  const { expo } = JSON.parse(read("../package.json")) as { expo: { autolinking: { android: { buildFromSource: string[] } } } };
  const own = expo.autolinking.android.buildFromSource;
  for (const file of readdirSync(new URL(`${ROOT}patches`, import.meta.url)).filter((f) => f.startsWith("expo-"))) {
    const name = file.split("@")[0]!;
    assert.ok(own.includes(name), name);
    // What its source asks for must be there as source too.
    for (const [, project] of read(`../node_modules/${name}/android/build.gradle`).matchAll(/project\(':([^']+)'\)/g)) {
      assert.ok(own.includes(project!), `${project} for ${name}`);
    }
  }
});

test("the location task is there before any page", () => {
  // Without a screen the router loads no page, and the positions waited until the driver opened the app.
  assert.equal((JSON.parse(read("../package.json")) as { main: string }).main, "index.js");
  const imports = [...read("../index.js").matchAll(/^import "([^"]+)";$/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ["./lib/location-task", "expo-router/entry"]);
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
