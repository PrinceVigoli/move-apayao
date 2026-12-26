const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { gunzipSync } = require("node:zlib");
const { setOwnLook } = require("../plugins/withAndroidRelease");

/** A file of the Android project that Expo starts from at every build. */
function templateFile(name) {
  const tar = gunzipSync(
    fs.readFileSync(path.join(path.dirname(require.resolve("expo/package.json")), "template.tgz")),
  );
  for (let at = 0; at + 512 <= tar.length; ) {
    const file = tar.toString("utf8", at, at + 100).split("\0")[0];
    const size = parseInt(tar.toString("utf8", at + 124, at + 136), 8) || 0;
    if (file.endsWith(name)) return tar.toString("utf8", at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`${name} is not in Expo's template.`);
}

test("each app keeps its own look from its first window, whatever the phone's dark mode", () => {
  const start = templateFile("/MainApplication.kt");
  const delegate = "androidx.appcompat.app.AppCompatDelegate";
  for (const [app, mode] of [
    ["mobile", "MODE_NIGHT_NO"],
    ["driver", "MODE_NIGHT_YES"],
  ]) {
    const { expo } = require(`../../${app}/app.json`);
    const plugin = expo.plugins.find((entry) => String(entry).endsWith("plugins/withAndroidRelease"));
    assert.ok(plugin, app);
    const changed = setOwnLook(start, expo.userInterfaceStyle);
    const line = `    ${delegate}.setDefaultNightMode(${delegate}.${mode})\n`;
    // Before React Native starts, and nothing else is touched.
    assert.ok(changed.indexOf(line) > 0 && changed.indexOf(line) < changed.indexOf("loadReactNative(this)"), app);
    assert.equal(changed.replace(line, ""), start.replace(/\r\n/g, "\n"));
    assert.equal(setOwnLook(changed, expo.userInterfaceStyle), changed, "once");
  }
  assert.equal(setOwnLook(start, "automatic"), start);
  assert.throws(() => setOwnLook("class MainApplication", "light"), /onCreate missing/);
});

test("native release hook preserves dependencies, existing exclusions and development/iOS builds", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moveapayao-native-hook-"));
  const file = path.join(dir, "package.json");
  const original = {
    name: "test-app",
    dependencies: {
      "expo-dev-client": "6.0.21",
      "expo-image-picker": "17.0.11",
    },
    expo: { autolinking: { android: { exclude: ["unused-example"] } } },
  };
  const run = (platform, profile) =>
    execFileSync(
      process.execPath,
      [path.join(__dirname, "configure-native-release.cjs")],
      {
        cwd: dir,
        windowsHide: true,
        env: {
          ...process.env,
          EAS_BUILD_PLATFORM: platform,
          EAS_BUILD_PROFILE: profile,
        },
      },
    );
  try {
    fs.writeFileSync(file, JSON.stringify(original));
    run("android", "development");
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), original);
    run("ios", "production");
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), original);
    for (const profile of ["production", "pilot", "preview"]) {
      run("android", profile);
      const pkg = JSON.parse(fs.readFileSync(file));
      assert.deepEqual(pkg.dependencies, original.dependencies);
      const excluded = pkg.expo.autolinking.android.exclude;
      for (const name of [
        "unused-example",
        "expo-dev-client",
        "expo-dev-launcher",
        "expo-dev-menu",
        "expo-dev-menu-interface",
      ])
        assert.ok(excluded.includes(name));
      assert.ok(!excluded.includes("expo-image-picker"));
      assert.equal(excluded.length, 5);
    }
  } finally {
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith("moveapayao-native-hook-"));
    fs.rmSync(dir, { recursive: true });
  }
});
