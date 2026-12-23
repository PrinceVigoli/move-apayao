/**
 * The Home greeting (review 2026-12-23, D5). Before the profile loads, and
 * for an account without a name, it is a plain "Hello": never "Hello,
 * Driver", which looked like the app had the wrong name.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
export interface DriverGreeting {
  /** "Hello, Ana" or "Hello". */
  text: string;
  /** Upper-case first letter of the first name, for the avatar; null without a name. */
  initial: string | null;
}

export function driverGreeting(fullName: string | null | undefined): DriverGreeting {
  const first = typeof fullName === "string" ? fullName.trim().split(/\s+/)[0] ?? "" : "";
  if (!first) return { text: "Hello", initial: null };
  return { text: `Hello, ${first}`, initial: first.charAt(0).toUpperCase() };
}
