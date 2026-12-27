const {
  withGradleProperties,
  withAndroidManifest,
  withMainApplication,
} = require("expo/config-plugins");

const NIGHT_MODE = { light: "MODE_NIGHT_NO", dark: "MODE_NIGHT_YES" };

/**
 * The app's own look (userInterfaceStyle) from before its first window.
 * expo-system-ui sets it only after React Native has coloured the strip behind
 * the phone's three keys. The strip and the message boxes then followed the
 * phone: black under the light passenger app when the phone is in dark mode.
 */
function setOwnLook(source, style) {
  const mode = NIGHT_MODE[style];
  if (!mode || source.includes("setDefaultNightMode")) return source;
  const start = /override fun onCreate\(\) \{\s*super\.onCreate\(\)/;
  if (!start.test(source)) throw new Error("MainApplication.onCreate missing.");
  const delegate = "androidx.appcompat.app.AppCompatDelegate";
  return source.replace(start, `$&\n    ${delegate}.setDefaultNightMode(${delegate}.${mode})`);
}

// Generated android/ files are excluded from source control; apply on every prebuild.
module.exports = function withAndroidRelease(config) {
  // Code shrinking (R8) stays OFF. With it on, driver build 1.0.1 (5) could not
  // read its saved sign-in: R8 renamed Expo module classes that are looked up
  // by name at runtime (ExpoSecureStore options, the headless task loader), so
  // the app hung on launch and background location could not authenticate.
  // Re-enable only with keep rules for Expo modules and an on-device check.
  config = withGradleProperties(config, (mod) => {
    for (const [key, value] of Object.entries({
      "android.enableMinifyInReleaseBuilds": "false",
      "android.enableShrinkResourcesInReleaseBuilds": "false",
      edgeToEdgeEnabled: "true",
    })) {
      mod.modResults = mod.modResults.filter((item) => item.key !== key);
      mod.modResults.push({ type: "property", key, value });
    }
    return mod;
  });
  config = withMainApplication(config, (mod) => {
    mod.modResults.contents = setOwnLook(mod.modResults.contents, config.userInterfaceStyle);
    return mod;
  });
  return withAndroidManifest(config, (mod) => {
    const application = mod.modResults.manifest.application?.[0];
    if (!application) throw new Error("Android application missing.");
    application.$["android:resizeableActivity"] = "true";
    const main = application.activity?.find(
      (item) => item.$["android:name"] === ".MainActivity",
    );
    if (!main) throw new Error("MainActivity missing.");
    main.$["android:screenOrientation"] = "unspecified";
    main.$["android:resizeableActivity"] = "true";
    delete main.$["android:minAspectRatio"];
    delete main.$["android:maxAspectRatio"];
    return mod;
  });
};
module.exports.setOwnLook = setOwnLook;
