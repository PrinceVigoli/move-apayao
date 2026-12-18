import { test } from "node:test";
import assert from "node:assert/strict";
import * as legalContent from "@workspace/legal-content";
import { PRIVACY_VERSION, TERMS_VERSION, needsAgeConfirmation, needsReconsent } from "./legal-versions";

test("bundled versions come from @workspace/legal-content", () => {
  assert.equal(TERMS_VERSION, legalContent.TERMS_VERSION);
  assert.equal(PRIVACY_VERSION, legalContent.PRIVACY_VERSION);
  assert.match(TERMS_VERSION, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(PRIVACY_VERSION, /^\d{4}-\d{2}-\d{2}$/);
});

test("needsReconsent compares stored < bundled; null needs consent", () => {
  const older = "2020-01-01";
  const newer = "2999-01-01";
  const cases: { user: { termsVersion?: string | null; privacyVersion?: string | null }; want: boolean }[] = [
    { user: { termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION }, want: false },
    { user: { termsVersion: null, privacyVersion: PRIVACY_VERSION }, want: true },
    { user: { termsVersion: TERMS_VERSION, privacyVersion: null }, want: true },
    { user: {}, want: true },
    { user: { termsVersion: older, privacyVersion: PRIVACY_VERSION }, want: true },
    { user: { termsVersion: TERMS_VERSION, privacyVersion: older }, want: true },
    // Agreed on a newer build: an older build must not ask again (C13).
    { user: { termsVersion: newer, privacyVersion: newer }, want: false },
  ];
  for (const c of cases) assert.equal(needsReconsent(c.user), c.want, JSON.stringify(c.user));
});

test("needsAgeConfirmation is true only while ageConfirmedAt is null", () => {
  assert.equal(needsAgeConfirmation({ ageConfirmedAt: null }), true);
  assert.equal(needsAgeConfirmation({}), true);
  assert.equal(needsAgeConfirmation({ ageConfirmedAt: "2026-12-01T00:00:00Z" }), false);
});
