import { PRIVACY_VERSION, TERMS_VERSION } from "@workspace/legal-content";

export { PRIVACY_VERSION, TERMS_VERSION };

/** ISO dates sort correctly as strings (C13). */
export const LEGAL_VERSION_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** True when a client claims a document version newer than the server knows. */
export function isVersionNewerThanServer(version: string, serverVersion: string): boolean {
  return LEGAL_VERSION_PATTERN.test(version) && version > serverVersion;
}

export interface RegisterConsentInput {
  termsVersion: string;
  acceptedPrivacy?: true;
  privacyVersion?: string;
  ageConfirmed?: true;
}

export interface ConsentFields {
  termsAcceptedAt: Date;
  termsVersion: string;
  privacyVersion: string | null;
  privacyAcceptedAt: Date | null;
  ageConfirmedAt: Date | null;
}

/**
 * Consent columns for a new account. An old app sends only acceptedTerms, so
 * its privacy columns stay null and the new app asks that user again.
 */
export function consentFieldsForRegister(body: RegisterConsentInput, now: Date): ConsentFields {
  const privacyGiven = body.acceptedPrivacy === true && !!body.privacyVersion;
  return {
    termsAcceptedAt: now,
    termsVersion: body.termsVersion,
    privacyVersion: privacyGiven ? body.privacyVersion! : null,
    privacyAcceptedAt: privacyGiven ? now : null,
    ageConfirmedAt: body.ageConfirmed === true ? now : null,
  };
}

/**
 * Whether the user must agree again. Compares stored < bundled, so a user who
 * agreed on a newer build is not prompted by an older one (C13).
 */
export function needsReconsent(
  user: { termsVersion: string | null; privacyVersion: string | null },
  termsVersion: string,
  privacyVersion: string,
): boolean {
  return (
    user.termsVersion == null ||
    user.termsVersion < termsVersion ||
    user.privacyVersion == null ||
    user.privacyVersion < privacyVersion
  );
}
