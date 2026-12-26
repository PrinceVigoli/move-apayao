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

test("wiring: a cancel that landed without an answer shows the cancelled trip, not the sheet", () => {
  const screen = read("../app/trip/[id].tsx");
  // A sheet covers the whole screen, "Trip cancelled" included.
  assert.match(screen, /visible=\{inFront && cancelVisible && !isCancelled\}/);
  assert.match(screen, /visible=\{inFront && noShowVisible && !isCancelled\}/);
  // The poll may read it while the answer is awaited: then nothing failed.
  const failed = screen.slice(screen.indexOf('if (failure.kind === "unknown")'), screen.indexOf('"Could not cancel"'));
  assert.match(failed, /if \(knownTrip\(\)\?\.status === "cancelled"\) return;/);
  // "Vehicle problem" ended the shift: told then, for the driver may leave before the time is up.
  assert.match(
    screen,
    /\(cancelInFlight\.current \|\| cancelOutcomeUnknown\.current\) && sessionTrip && cancelTakesDriverOffline\(sessionTrip\)/,
  );
});
