import { test } from "node:test";
import assert from "node:assert/strict";
import { PRIVACY_VERSION, TERMS_VERSION, needsAgeConfirmation, needsReconsent } from "./legal-versions";

test("bundled versions", () => {
  assert.equal(TERMS_VERSION, "2026-10-30");
  assert.equal(PRIVACY_VERSION, "2026-11-04");
});

test("needsReconsent compares stored < bundled; null needs consent", () => {
  const cases: { user: { termsVersion?: string | null; privacyVersion?: string | null }; want: boolean }[] = [
    { user: { termsVersion: "2026-10-30", privacyVersion: "2026-11-04" }, want: false },
    { user: { termsVersion: null, privacyVersion: "2026-11-04" }, want: true },
    { user: { termsVersion: "2026-10-30", privacyVersion: null }, want: true },
    { user: {}, want: true },
    { user: { termsVersion: "2026-10-29", privacyVersion: "2026-11-04" }, want: true },
    { user: { termsVersion: "2026-10-30", privacyVersion: "2026-10-30" }, want: true },
    // Agreed on a newer build: an older build must not ask again (C13).
    { user: { termsVersion: "2027-01-01", privacyVersion: "2027-01-01" }, want: false },
  ];
  for (const c of cases) assert.equal(needsReconsent(c.user), c.want, JSON.stringify(c.user));
});

test("needsAgeConfirmation is true only while ageConfirmedAt is null", () => {
  assert.equal(needsAgeConfirmation({ ageConfirmedAt: null }), true);
  assert.equal(needsAgeConfirmation({}), true);
  assert.equal(needsAgeConfirmation({ ageConfirmedAt: "2026-12-01T00:00:00Z" }), false);
});
