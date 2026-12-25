import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("'Please tick every box' goes away when every box is ticked; another error stays", () => {
  assert.match(
    read("../components/ConsentBlock.tsx"),
    /return error === CONSENT_INCOMPLETE_MESSAGE && consentComplete\(choices, showAge\) \? null : error;/,
  );
});

test("sign-up and the agree-again page both do it, with the boxes they show", () => {
  const signUp = read("../app/(auth)/signup.tsx");
  assert.match(signUp, /setConsent\(next\);\s*setError\(\(old\) => errorAfterTicks\(old, next, false\)\);/);
  assert.match(signUp, /consentComplete\(consent, false\)/);
  const again = read("../components/ReconsentGate.tsx");
  assert.match(again, /onConsentChange\(next\);\s*setError\(\(old\) => errorAfterTicks\(old, next, showAge\)\);/);
});
