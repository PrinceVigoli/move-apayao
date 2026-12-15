import Constants from "expo-constants";

/**
 * Which of the two driver builds this is. `app.config.js` sets
 * `extra.appVariant` from the APP_VARIANT build env var; an unset or
 * unrecognised value means the E-Jeep build.
 */
export type AppVariant = "ejeep" | "trike";

export const APP_VARIANT: AppVariant =
  Constants.expoConfig?.extra?.appVariant === "trike" ? "trike" : "ejeep";

export type DriverAppHeader = "ejeep-driver" | "trike-driver";

const VARIANTS: Record<
  AppVariant,
  { header: DriverAppHeader; name: string; package: string }
> = {
  ejeep: {
    header: "ejeep-driver",
    name: "MOVE E-Jeep Driver",
    package: "com.moveapayao.driver",
  },
  trike: {
    header: "trike-driver",
    name: "MOVE Trike Driver",
    package: "com.moveapayao.trike",
  },
};

export const DRIVER_APP_HEADER: DriverAppHeader = VARIANTS[APP_VARIANT].header;
export const APP_DISPLAY_NAME: string = VARIANTS[APP_VARIANT].name;

/** The sibling app, used by the wrong-app gate to point drivers at the right download. */
export const OTHER_APP: { name: string; package: string; header: DriverAppHeader } =
  VARIANTS[APP_VARIANT === "ejeep" ? "trike" : "ejeep"];

/** Header every request to the API must carry so the server can check the app. */
export function appHeaders(): { "X-Move-App": DriverAppHeader } {
  return { "X-Move-App": DRIVER_APP_HEADER };
}
