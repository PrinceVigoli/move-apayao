/**
 * Location-required gate for the driver apps (Part 16, Task 41).
 *
 * The gate itself is the last entry in lib/driver-gates.ts (wrong-app, then
 * re-consent, then municipality, then location): this module only says
 * whether location is off and what the gate screen does about it. Losing
 * location while idle shows the full-screen gate and takes the driver offline
 * through the gate's `stopsBroadcasting` (the Task 3 `suspended` path). With
 * active work it is deferred to a banner and nothing about the trip, run or
 * SOS changes (review B1, B2, rule 13).
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */

import type { WorkVariant } from "./driver-mode";

export const LOCATION_GATE_TITLE = "Turn on location";
export const LOCATION_GATE_BODY =
  "MOVE needs your location to show you to passengers, record your trips and keep you safe. Turn on location to continue.";
/** Gate body for the e-trike: it works a route, not trips (spec §5.4). */
export const LOCATION_GATE_BODY_ETRIKE =
  "MOVE needs your location to show your e-trike to signed-in passengers and keep you safe. Turn on location to continue.";
export function locationGateBody(variant: WorkVariant): string {
  return variant === "etrike" ? LOCATION_GATE_BODY_ETRIKE : LOCATION_GATE_BODY;
}

/**
 * The prompt shown while online with only "while using the app" (or
 * one-time) location (review 2026-12-23, D6): what to allow, why, and an
 * "Open settings" button. Android calls the choice "Allow all the time",
 * iOS "Always".
 */
export function alwaysLocationPrompt(
  variant: WorkVariant,
  platform: string,
): { title: string; body: string; action: string } {
  const choice = platform === "ios" ? "Always" : "Allow all the time";
  const why =
    variant === "trike"
      ? "Without it, ride requests stop when the app is closed or the screen is off."
      : variant === "etrike"
        ? "Without it, passengers stop seeing your e-trike when the app is closed or the screen is off."
        : "Without it, passengers stop seeing your e-jeep when the app is closed or the screen is off.";
  return {
    title: `Set location to "${choice}"`,
    body: `${why} Tap Open settings, then Location, then "${choice}".`,
    action: "Open settings",
  };
}

/**
 * Deferred-gate banner while there is active work (review B2). Both apps call
 * the work a "trip", as their Home does.
 */
export function locationDeferredWorkCopy(variant: WorkVariant): string {
  if (variant === "etrike") return LOCATION_DEFERRED_UNKNOWN;
  return "Location is off — turn it on to finish this trip";
}
/** Label of the compact chip that opens the location settings (I1). */
export const LOCATION_SETTINGS_CHIP_LABEL = "Open location settings";
/** Deferred while active work is not known yet: must not mention a trip or run. */
export const LOCATION_DEFERRED_UNKNOWN = "Location is off. Turn it on to keep working.";
export const GO_ONLINE_LOCATION_ERROR = "Turn on location to go online.";

/** Foreground re-check period (Part 16), on top of each return to the app. */
export const LOCATION_RECHECK_MS = 30_000;
/** The same while the phone's location is off: the driver is turning it on right now. */
export const LOCATION_OFF_RECHECK_MS = 5_000;

/**
 * expo-location's foreground permission status ("granted", "denied",
 * "undetermined"). A string, so expo's `PermissionStatus` enum passes in.
 */
export type LocationPermission = string;

export type LocationGateState = "ok" | "no_permission" | "services_off";

export interface LocationCheck {
  permission: LocationPermission;
  /** null: the services check could not be made. That never blocks. */
  servicesEnabled: boolean | null;
}

/**
 * The Part 16 decision: foreground permission ("while using the app") is the
 * minimum, then the phone's location services must be on. Background
 * permission is not part of the gate; it is asked for when going online.
 */
export function locationGateState(input: LocationCheck): LocationGateState {
  if (input.permission !== "granted") return "no_permission";
  if (input.servicesEnabled === false) return "services_off";
  return "ok";
}

/** `null`: not checked yet this app session. Never gate on a guess. */
export function locationOffFrom(check: LocationCheck | null): boolean {
  return check !== null && locationGateState(check) !== "ok";
}

export type LocationSettingsTarget = "app_settings" | "location_source_settings";

/**
 * Where "Open settings" goes. Missing permission: the app's settings. Phone
 * location off: on Android the system location page
 * (`android.settings.LOCATION_SOURCE_SETTINGS` via `Linking.sendIntent`);
 * iOS cannot open that page, so the app's settings there.
 */
export function locationSettingsTarget(
  gate: Exclude<LocationGateState, "ok">,
  platform: string,
): LocationSettingsTarget {
  if (gate === "services_off" && platform === "android") return "location_source_settings";
  return "app_settings";
}

/**
 * Whether a check should show the OS permission prompt. Automatic checks
 * (app start, return to the app, the 30 s timer) prompt only when the driver
 * was never asked. "Try again" asks again while the OS still allows it.
 */
export function shouldAskLocationPermission(input: {
  status: LocationPermission;
  canAskAgain: boolean;
  userAction: boolean;
}): boolean {
  if (input.status === "granted") return false;
  if (input.userAction) return input.canAskAgain;
  return input.status === "undetermined";
}

/**
 * Go-online precondition for the location gate (the one gate goOnline
 * honours itself). Made from a fresh check, not the last 30 s result.
 */
export function goOnlineLocationError(
  check: LocationCheck,
  message: string = GO_ONLINE_LOCATION_ERROR,
): string | null {
  return locationGateState(check) === "ok" ? null : message;
}

/**
 * Which deferred-gate banner to show over the normal screens. Location off
 * wins over an earlier deferred gate (re-consent, municipality): it is the
 * one the driver must fix to finish the trip (review B2), and the earlier
 * gate still applies first once the work ends. Null when no gate is deferred.
 */
export function deferredBannerGate<G extends string>(input: {
  gate: G | null;
  deferred: boolean;
  locationOff: boolean;
}): G | "location" | null {
  if (!input.deferred || input.gate === null) return null;
  return input.locationOff ? "location" : input.gate;
}

/**
 * Restoring a saved shift after an app restart needs a fix. While location
 * is off (a deferred gate during active work) the restore waits and keeps the
 * saved shift, instead of failing and clearing it mid-trip (B2). If the work
 * ends first, the gate applies and the suspended path clears it.
 */
export function shouldRestoreShift(input: { locationOff: boolean }): boolean {
  return !input.locationOff;
}
