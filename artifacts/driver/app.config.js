const base = require("./app.json").expo;

const VARIANTS = {
  ejeep: {
    name: "MOVE LGU Driver",
    scheme: "moveapayaodriver",
    id: "com.moveapayao.driver",
    locationText:
      "MOVE LGU Driver uses your location while you are online, during trips and during an SOS, to show your vehicle to signed-in passengers and to keep you safe.",
  },
  trike: {
    name: "MOVE C-trike Driver",
    scheme: "moveapayaotrike",
    id: "com.moveapayao.trike",
    locationText:
      "MOVE C-trike Driver uses your location to show your position to passengers and match you with ride requests.",
  },
};

module.exports = () => {
  const appVariant = process.env.APP_VARIANT || "ejeep";
  const variant = Object.prototype.hasOwnProperty.call(VARIANTS, appVariant)
    ? VARIANTS[appVariant]
    : undefined;
  if (!variant) {
    throw new Error(`Unknown APP_VARIANT "${appVariant}". Use "ejeep" or "trike".`);
  }

  const androidKey = process.env.GOOGLE_MAPS_ANDROID_API_KEY;
  const iosKey = process.env.GOOGLE_MAPS_IOS_API_KEY;
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON ?? "./google-services.json";
  const apiUrl = process.env.EXPO_PUBLIC_API_URL;
  const releaseBuild =
    process.env.EAS_BUILD === "true" &&
    // The pilot APKs talk to the real API too (final review B minor 8).
    ["preview", "production", "pilot", "preview-trike", "production-trike", "pilot-trike"].includes(
      process.env.EAS_BUILD_PROFILE ?? "",
    );

  if (
    process.env.EAS_BUILD === "true" &&
    process.env.EAS_BUILD_PLATFORM === "android" &&
    !androidKey
  ) {
    throw new Error(
      "GOOGLE_MAPS_ANDROID_API_KEY is required for an Android EAS build. " +
        "Add it to the EAS environment selected by this build profile.",
    );
  }

  if (releaseBuild) {
    let parsed;
    try {
      parsed = new URL(apiUrl);
    } catch {
      throw new Error("EXPO_PUBLIC_API_URL must be a valid HTTPS URL for preview/production builds.");
    }
    const host = parsed.hostname.toLowerCase();
    if (
      parsed.protocol !== "https:" ||
      host === "localhost" ||
      host === "127.0.0.1" ||
      host.endsWith(".ngrok-free.app") ||
      host.endsWith(".ngrok-free.dev")
    ) {
      throw new Error(
        "EXPO_PUBLIC_API_URL must use the permanent HTTPS API hostname for preview/production builds.",
      );
    }
  }

  return {
    ...base,
    name: variant.name,
    scheme: variant.scheme,
    plugins: base.plugins.map((plugin) => {
      if (Array.isArray(plugin) && plugin[0] === "expo-location") {
        return [
          plugin[0],
          {
            ...plugin[1],
            locationAlwaysAndWhenInUsePermission: variant.locationText,
            locationWhenInUsePermission: variant.locationText,
          },
        ];
      }
      // Only the C-trike app has a chat, so only it may use the camera.
      if (Array.isArray(plugin) && plugin[0] === "expo-image-picker" && appVariant === "trike") {
        return [
          plugin[0],
          {
            ...plugin[1],
            cameraPermission: "MOVE C-trike Driver uses the camera to send a photo to your passenger.",
            photosPermission: "Choose a photo to send to your passenger.",
          },
        ];
      }
      // Only the C-trike app gets ride offers, so only it carries their sound.
      if (plugin === "expo-notifications" && appVariant === "trike") {
        return [plugin, { sounds: ["./assets/sounds/offer_ring.wav"] }];
      }
      return plugin;
    }),
    extra: { ...base.extra, appVariant },
    ios: {
      ...base.ios,
      bundleIdentifier: variant.id,
      ...(iosKey ? { config: { googleMapsApiKey: iosKey } } : {}),
    },
    android: {
      ...base.android,
      package: variant.id,
      googleServicesFile,
      ...(androidKey ? { config: { googleMaps: { apiKey: androidKey } } } : {}),
    },
  };
};
