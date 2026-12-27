/**
 * Part 14: the driver's municipality (sign-up picker, the one-time gate for
 * drivers with none, and the Profile row).
 *
 * The list of towns comes from the generated `Municipality` enum (OpenAPI
 * codegen); this file keeps only the copy and the pure gate decision, free of
 * React Native imports so it can be unit tested with node:test.
 */

export const MUNICIPALITY_LABEL = "Municipality where you operate";
export const MUNICIPALITY_GATE_TITLE = "Choose your municipality";
export const MUNICIPALITY_GATE_BODY =
  "Pick the town where you drive. You can't start work until you choose. Only the MOVE Apayao office can change it later.";
/** Same text as the server's 400 for a driver-app sign-up without one. */
export const MUNICIPALITY_REQUIRED_MESSAGE = "Choose the municipality where you operate.";
export const MUNICIPALITY_SAVE_FAILED = "Could not save your municipality. Please try again.";
/** Profile value while none is set (the gate is up then, unless deferred). */
export const MUNICIPALITY_NOT_SET = "Not set";

/**
 * Whether the municipality gate is pending, from the profile fetched this app
 * session (rule 16: the caller passes only session-latched data).
 *
 * Only an approved driver signs in to the driver app (applicants are signed
 * out at login), and only a driver's profile response carries
 * `driverProfile`. The gate is pending only when the server says the
 * municipality is explicitly null. Undefined (a server without the field, or
 * no profile row) is not a reason to block a driver.
 */
export function needsMunicipalityChoice(profile: {
  user?: { role?: string | null } | null;
  driverProfile?: { municipality?: string | null } | null;
} | undefined): boolean {
  if (!profile || profile.user?.role !== "driver") return false;
  return !!profile.driverProfile && profile.driverProfile.municipality === null;
}

/** A sign-up or gate choice is valid only if it is one of the offered towns. */
export function isMunicipalityChoice(
  value: string | null | undefined,
  options: readonly string[],
): value is string {
  return typeof value === "string" && options.includes(value);
}
