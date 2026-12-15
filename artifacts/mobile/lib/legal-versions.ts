/**
 * Legal document versions bundled with this build. They match `legalVersion`
 * and `privacyVersion` in artifacts/landing/src/content/site.ts and the
 * server's lib/legal-versions.ts. Task 21 moves them into
 * @workspace/legal-content; this file is the one import to swap.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
export const TERMS_VERSION = "2026-10-30";
export const PRIVACY_VERSION = "2026-11-04";

interface ConsentFields {
  termsVersion?: string | null;
  privacyVersion?: string | null;
  ageConfirmedAt?: string | null;
}

/**
 * Whether the user must agree again: a stored version older than the bundled
 * one, or none at all. ISO dates compare as strings. stored < bundled, so a
 * user who agreed on a newer build is not asked again by an older one (C13).
 */
export function needsReconsent(user: ConsentFields): boolean {
  return (
    user.termsVersion == null ||
    user.termsVersion < TERMS_VERSION ||
    user.privacyVersion == null ||
    user.privacyVersion < PRIVACY_VERSION
  );
}

/** The age box shows, and POST /auth/consent requires it, while this is true. */
export function needsAgeConfirmation(user: ConsentFields): boolean {
  return user.ageConfirmedAt == null;
}
