import { PRIVACY_VERSION, TERMS_VERSION } from "@workspace/legal-content";

/**
 * Legal document versions bundled with this build. They come from
 * @workspace/legal-content, the single source shared with the API server and
 * the website, so the three cannot drift apart.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
export { PRIVACY_VERSION, TERMS_VERSION };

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
