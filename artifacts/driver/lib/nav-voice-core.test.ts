import assert from "node:assert/strict";
import test from "node:test";
import { isFilipinoTag, pickFilipinoVoice, speechOptionsFor } from "./nav-voice-core";

test("isFilipinoTag accepts fil and tl tags in any case or separator", () => {
  for (const tag of ["fil", "fil-PH", "FIL_ph", "tl", "tl-PH", "tl_PH"]) assert.equal(isFilipinoTag(tag), true, tag);
  for (const tag of ["en-US", "en-PH", "es-ES", "ilo", ""]) assert.equal(isFilipinoTag(tag), false, tag);
});

test("pickFilipinoVoice prefers a Philippine-region voice, else any Filipino one, else null", () => {
  const en = { identifier: "en1", language: "en-US" };
  const tl = { identifier: "tl1", language: "tl" };
  const filPh = { identifier: "fil-ph-x", language: "fil-PH" };
  assert.deepEqual(pickFilipinoVoice([en, tl, filPh]), filPh);
  assert.deepEqual(pickFilipinoVoice([en, tl]), tl);
  assert.equal(pickFilipinoVoice([en]), null);
  assert.equal(pickFilipinoVoice([]), null);
});

test("speechOptionsFor uses the picked Filipino voice only for Filipino; English otherwise", () => {
  const filPh = { identifier: "fil-ph-x", language: "fil-PH" };
  assert.deepEqual(speechOptionsFor("fil", filPh), { language: "fil-PH", voice: "fil-ph-x" });
  assert.deepEqual(speechOptionsFor("fil", null), { language: "en-US" });
  assert.deepEqual(speechOptionsFor("en", filPh), { language: "en-US" });
});
