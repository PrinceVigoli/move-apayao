import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const LGU_TEXT = "MOVE LGU Driver uses your location while you are online to show your vehicle to passengers on your route and to keep you safe.";
const CTRIKE_TEXT = "MOVE C-trike Driver uses your location to broadcast your position to nearby passengers and match you with ride requests.";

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

test("lib/app-variant.ts carries the same names", () => {
  const src = readFileSync(new URL("./app-variant.ts", import.meta.url), "utf8");
  assert.match(src, /name: "MOVE LGU Driver"/);
  assert.match(src, /name: "MOVE C-trike Driver"/);
  assert.doesNotMatch(src, /MOVE E-Jeep Driver|MOVE Trike Driver/);
});
