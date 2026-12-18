const {
  withGradleProperties,
  withAndroidManifest,
} = require("expo/config-plugins");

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
