import assert from "node:assert/strict";
import test from "node:test";
import {
  PRIVACY_VERSION,
  TERMS_VERSION,
  consentFieldsForRegister,
  isVersionNewerThanServer,
  needsReconsent,
} from "./consent";

const now = new Date("2026-12-15T02:00:00.000Z");

test("legacy register body leaves privacy fields null", () => {
  const f = consentFieldsForRegister({ termsVersion: "2026-10-30" }, now);
  assert.equal(f.termsAcceptedAt, now);
  assert.equal(f.termsVersion, "2026-10-30");
  assert.equal(f.privacyVersion, null);
  assert.equal(f.privacyAcceptedAt, null);
  assert.equal(f.ageConfirmedAt, null);
});

test("a new body sets every consent field", () => {
  const f = consentFieldsForRegister(
    {
      termsVersion: TERMS_VERSION,
      acceptedPrivacy: true,
      privacyVersion: PRIVACY_VERSION,
      ageConfirmed: true,
    },
    now,
  );
  assert.deepEqual(f, {
    termsAcceptedAt: now,
    termsVersion: TERMS_VERSION,
    privacyVersion: PRIVACY_VERSION,
    privacyAcceptedAt: now,
    ageConfirmedAt: now,
  });
});

test("ageConfirmed alone sets age_confirmed_at, without privacy fields", () => {
  const f = consentFieldsForRegister({ termsVersion: TERMS_VERSION, ageConfirmed: true }, now);
  assert.equal(f.ageConfirmedAt, now);
  assert.equal(f.privacyVersion, null);
});

test("acceptedPrivacy without a version is not recorded", () => {
  const f = consentFieldsForRegister({ termsVersion: TERMS_VERSION, acceptedPrivacy: true }, now);
  assert.equal(f.privacyVersion, null);
  assert.equal(f.privacyAcceptedAt, null);
});

test("needsReconsent is true for null or outdated versions on either document", () => {
  const ok = { termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION };
  assert.equal(needsReconsent(ok, TERMS_VERSION, PRIVACY_VERSION), false);
  assert.equal(needsReconsent({ ...ok, privacyVersion: null }, TERMS_VERSION, PRIVACY_VERSION), true);
  assert.equal(needsReconsent({ ...ok, termsVersion: null }, TERMS_VERSION, PRIVACY_VERSION), true);
  assert.equal(needsReconsent({ ...ok, privacyVersion: "2026-10-30" }, TERMS_VERSION, PRIVACY_VERSION), true);
  assert.equal(needsReconsent({ ...ok, termsVersion: "2026-08-27" }, TERMS_VERSION, PRIVACY_VERSION), true);
});

test("needsReconsent is false when stored is newer than bundled (C13)", () => {
  assert.equal(
    needsReconsent({ termsVersion: "2027-01-01", privacyVersion: "2027-01-02" }, TERMS_VERSION, PRIVACY_VERSION),
    false,
  );
});

test("versions newer than the server's constants are rejected", () => {
  assert.equal(isVersionNewerThanServer("2027-01-01", PRIVACY_VERSION), true);
  assert.equal(isVersionNewerThanServer(PRIVACY_VERSION, PRIVACY_VERSION), false);
  assert.equal(isVersionNewerThanServer("2026-01-01", PRIVACY_VERSION), false);
});
