import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// C17: account deletion must clear every consent column it knows about.
test("account deletion clears the privacy consent columns", () => {
  const src = readFileSync(new URL("../routes/account-deletion.ts", import.meta.url), "utf8");
  for (const col of ["termsVersion", "privacyVersion", "privacyAcceptedAt", "ageConfirmedAt"]) {
    assert.match(src, new RegExp(`${col}:null`), `${col} must be cleared on deletion`);
  }
});
