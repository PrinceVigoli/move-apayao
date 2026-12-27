import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const LGU_TEXT = "MOVE LGU Driver uses your location while you are online, during trips and during an SOS, to show your vehicle to signed-in passengers and to keep you safe.";
const CTRIKE_TEXT = "MOVE C-trike Driver uses your location to show your position to passengers and match you with ride requests.";

function configFor(variant: string) {
  const prev = process.env.APP_VARIANT;
  process.env.APP_VARIANT = variant;
  try {
    delete require.cache[require.resolve("../app.config.js")];
    return require("../app.config.js")();
  } finally {
    if (prev === undefined) delete process.env.APP_VARIANT; else process.env.APP_VARIANT = prev;
  }
}
const locationPlugin = (c: any) => c.plugins.find((p: unknown) => Array.isArray(p) && p[0] === "expo-location")[1];

test("LGU build: new name, same ids, no 'ride requests' in the permission text", () => {
  const c = configFor("ejeep");
  assert.equal(c.name, "MOVE LGU Driver");
  assert.equal(c.scheme, "moveapayaodriver");
  assert.equal(c.android.package, "com.moveapayao.driver");
  assert.equal(c.ios.bundleIdentifier, "com.moveapayao.driver");
  assert.equal(locationPlugin(c).locationWhenInUsePermission, LGU_TEXT);
  assert.equal(locationPlugin(c).locationAlwaysAndWhenInUsePermission, LGU_TEXT);
  assert.doesNotMatch(locationPlugin(c).locationWhenInUsePermission, /ride requests/);
  assert.doesNotMatch(locationPlugin(c).locationAlwaysAndWhenInUsePermission, /ride requests/);
});

test("C-trike build: new name, same ids", () => {
  const c = configFor("trike");
  assert.equal(c.name, "MOVE C-trike Driver");
  assert.equal(c.scheme, "moveapayaotrike");
  assert.equal(c.android.package, "com.moveapayao.trike");
  assert.equal(locationPlugin(c).locationWhenInUsePermission, CTRIKE_TEXT);
  assert.equal(locationPlugin(c).locationAlwaysAndWhenInUsePermission, CTRIKE_TEXT);
});

test("other plugins and the location flags are unchanged", () => {
  const base = require("../app.json").expo;
  const names = (ps: unknown[]) => ps.map((p) => (Array.isArray(p) ? p[0] : p));
  for (const v of ["ejeep", "trike"]) {
    const c = configFor(v);
    assert.deepEqual(names(c.plugins), names(base.plugins));
    assert.equal(locationPlugin(c).isAndroidBackgroundLocationEnabled, true);
    assert.equal(locationPlugin(c).isAndroidForegroundServiceEnabled, true);
  }
});

test("camera: only the C-trike build asks for it; the LGU build gets no camera, microphone or photos", () => {
  const picker = (c: any) => c.plugins.find((p: unknown) => Array.isArray(p) && p[0] === "expo-image-picker")[1];
  const lgu = picker(configFor("ejeep"));
  assert.deepEqual(lgu, { photosPermission: false, cameraPermission: false, microphonePermission: false });
  const trike = picker(configFor("trike"));
  assert.match(trike.cameraPermission, /^MOVE C-trike Driver uses the camera/);
  assert.equal(trike.microphonePermission, false);
});

test("the photo picker's own Android rules give each build exactly that", async () => {
  // The real plugin of the installed package, run on each build's settings.
  const { withAndroidImagePickerPermissions } = require("expo-image-picker/plugin/build/withImagePicker");
  for (const [variant, camera] of [["ejeep", false], ["trike", true]] as const) {
    const c = configFor(variant);
    const options = c.plugins.find((p: unknown) => Array.isArray(p) && p[0] === "expo-image-picker")[1];
    const out = withAndroidImagePickerPermissions(c, options);
    // What it takes out of the app's manifest, beside what app.json blocks.
    const written = await out.mods.android.manifest({
      ...out,
      modResults: { manifest: { $: {} } },
      modRequest: { platform: "android", modName: "manifest", nextMod: (x: unknown) => x },
    });
    const removed: string[] = written.modResults.manifest["uses-permission"]
      .filter((p: any) => p.$["tools:node"] === "remove")
      .map((p: any) => p.$["android:name"]);
    const blocked = [...c.android.blockedPermissions, ...removed];
    assert.equal(blocked.includes("android.permission.CAMERA"), !camera, variant);
    assert.ok(blocked.includes("android.permission.RECORD_AUDIO"), variant);
    assert.ok(blocked.includes("android.permission.READ_MEDIA_IMAGES"), variant);
    assert.ok(blocked.includes("android.permission.READ_MEDIA_VIDEO"), variant);
    assert.equal(out.android.permissions.some((p: string) => /CAMERA|RECORD_AUDIO|READ_MEDIA/.test(p)), false, variant);
    // Android 9 and older: the camera refuses to open without this one.
    assert.equal(blocked.includes("android.permission.WRITE_EXTERNAL_STORAGE"), false, variant);
  }
});

test("no phone backup of trips, chat and unsent photos, in both builds", () => {
  for (const v of ["ejeep", "trike"]) assert.equal(configFor(v).android.allowBackup, false, v);
});

test("lib/app-variant.ts carries the same names", () => {
  const src = readFileSync(new URL("./app-variant.ts", import.meta.url), "utf8");
  assert.match(src, /name: "MOVE LGU Driver"/);
  assert.match(src, /name: "MOVE C-trike Driver"/);
  assert.doesNotMatch(src, /MOVE E-Jeep Driver|MOVE Trike Driver/);
});
