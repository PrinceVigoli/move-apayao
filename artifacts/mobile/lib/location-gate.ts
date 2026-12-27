/**
 * Location-required gate for trike booking (Part 16, passenger app).
 *
 * The gate is screen-local to the trike booking screen (review B9): it is not
 * one of the app-wide gates in `passenger-gates.ts`. E-jeep schedules,
 * reservations, history and the account never look at it.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */

export const TRIKE_LOCATION_GATE_TITLE = "Turn on location";
export const TRIKE_LOCATION_GATE_BODY =
  "Turn on location to book a c-trike. MOVE uses it to set your pickup and show your c-trike arriving.";

/**
 * expo-location's foreground permission status: "granted", "denied" or
 * "undetermined". Typed as a string so expo's `PermissionStatus` enum passes
 * straight in.
 */
export type LocationPermission = string;

/** Foreground re-check period while the trike booking screen is in front. */
export const LOCATION_RECHECK_MS = 30_000;

export type LocationGateState = "ok" | "no_permission" | "services_off";

/**
 * The Part 16 decision (same shape as the driver apps'): foreground
 * permission is the minimum, then the phone's location services must be on.
 * `servicesEnabled: null` means the check could not be made (web, or the
 * call failed); that never blocks, the fix attempt decides instead.
 */
export function locationGateState(input: {
  permission: LocationPermission;
  servicesEnabled: boolean | null;
}): LocationGateState {
  if (input.permission !== "granted") return "no_permission";
  if (input.servicesEnabled === false) return "services_off";
  return "ok";
}

/**
 * What the trike booking screen shows for location:
 * - `checking`: the first permission request is still in flight; show no
 *   gate yet (once it finishes without a grant, that is `no_permission`);
 * - `no_permission` / `services_off`: the full-screen gate;
 * - `locating`: no fix yet, the precise watch (Task 62) is running;
 * - `no_fix`: the watch and its fallback found nothing; Task 62's Retry
 *   banner (the passenger may still place the pin by hand);
 * - `ok`.
 */
export type TrikeLocationView =
  | "checking"
  | LocationGateState
  | "locating"
  | "no_fix";

export function trikeLocationView(input: {
  permission: LocationPermission;
  servicesEnabled: boolean | null;
  loading: boolean;
  isFallback: boolean;
  error: string | null;
}): TrikeLocationView {
  if (input.permission === "undetermined" && input.loading) return "checking";
  const gate = locationGateState(input);
  if (gate !== "ok") return gate;
  if (!input.isFallback) return "ok";
  if (input.loading) return "locating";
  return input.error ? "no_fix" : "locating";
}

export type LocationSettingsTarget = "app_settings" | "location_source_settings";

/**
 * Where "Open settings" goes. Missing permission: the app's settings. Phone
 * location off: on Android the system location page
 * (`android.settings.LOCATION_SOURCE_SETTINGS`, via `Linking.sendIntent`);
 * iOS cannot open that page, so the app's settings there.
 */
export function locationSettingsTarget(
  gate: Exclude<LocationGateState, "ok">,
  platform: string,
): LocationSettingsTarget {
  if (gate === "services_off" && platform === "android") {
    return "location_source_settings";
  }
  return "app_settings";
}

/**
 * After a re-check (return to the app, focus, the 30 s timer): start a new
 * fix only when location just became usable again, so the gate clears
 * without a restart. A screen that is fine is left alone (no pin jump, no
 * restarted watch); a screen that is fine but never got a fix keeps Task 62's
 * Retry banner, which is the passenger's call.
 */
export function shouldRefixAfterRecheck(input: {
  before: { permission: LocationPermission; servicesEnabled: boolean | null };
  after: { permission: LocationPermission; servicesEnabled: boolean | null };
}): boolean {
  if (locationGateState(input.after) !== "ok") return false;
  return locationGateState(input.before) !== "ok";
}
