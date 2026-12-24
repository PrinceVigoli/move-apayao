/** Requests that close a sheet or a full-screen box to Back end by themselves on a weak signal. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cancelKeyAfter, classifyCancelError } from "./cancel-reasons";
import { offlineAwareErrorMessage } from "./offline-errors";
import { ANSWER_TIMEOUT_MS, withinTime } from "./within-time";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("a cancel without an answer: may be done, so the same request goes again", async () => {
  const late: unknown = await withinTime(new Promise<never>(() => {}), 5).catch((e: unknown) => e);
  const { kind } = classifyCancelError(late);
  assert.equal(kind, "unknown");
  assert.equal(cancelKeyAfter("k1", kind), "k1");
  assert.equal(offlineAwareErrorMessage(late), "No answer yet. Check your signal and try again.");
  assert.equal(ANSWER_TIMEOUT_MS, 20_000);
});

test("wiring: the cancel sheets and the two full-screen gates wait at most that long", () => {
  for (const [file, hook, request] of [
    ["../app/trip/[id].tsx", "useCancelTrip", "postCancelTrip(id, data)"],
    ["../components/MunicipalityGate.tsx", "useSetMyMunicipality", "setMyMunicipality(data)"],
    ["../components/ReconsentGate.tsx", "useRecordConsent", "recordConsent(data)"],
  ] as const) {
    const src = read(file);
    const call = src.slice(src.indexOf(`= ${hook}(`)).slice(0, 200);
    assert.ok(call.includes(`withinTime(${request}, ANSWER_TIMEOUT_MS)`), `${file}: ${hook}`);
  }
});
