/**
 * A request sent from a sheet or a full-screen box holds that box closed to
 * Back until its answer comes. React Native has no time limit of its own, so
 * on a stalled connection the person would be locked in.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");

const SENDERS = [
  ["../app/trip/[id].tsx", "useCancelTrip", "sendCancelTrip(id, data)"],
  ["../app/trip/[id].tsx", "useRateTrip", "sendRateTrip(id, data)"],
  ["../app/reservation/[id].tsx", "useCancelFixedLoopReservation", "cancelFixedLoopReservation(id, data)"],
  ["../components/RequiredRatingPrompt.tsx", "useRateTrip", "sendRateTrip(id, data)"],
  ["../components/RequiredRatingPrompt.tsx", "useRateFixedLoopReservation", "rateFixedLoopReservation(id, data)"],
  ["../components/ReconsentGate.tsx", "useRecordConsent", "recordConsent(data)"],
  ["../components/OnDemandBookingScreen.tsx", "useCreateTrip", "sendCreateTrip(data)"],
] as const;

test("cancel, rate, agree and book wait 20 seconds at the most", () => {
  for (const [path, hook, request] of SENDERS) {
    const call = read(path).match(new RegExp(`= ${hook}\\(\\{[\\s\\S]*?\\n  \\}\\);`))?.[0] ?? "";
    assert.ok(call, `${path}: ${hook}`);
    assert.ok(call.includes(`answerWithin(${request}, ANSWER_TIMEOUT_MS)`), `${path}: ${request}`);
  }
});

test("no other sheet or full-screen box sends without a limit", () => {
  for (const folder of ["app", "components"]) {
    const root = fileURLToPath(new URL(`../${folder}`, import.meta.url));
    for (const file of readdirSync(root, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".tsx"))) {
      const text = readFileSync(`${root}/${file}`, "utf8");
      if (!text.includes("<Modal")) continue;
      assert.doesNotMatch(text, /= use(?:Accept|Cancel|Confirm|Create|Deactivate|Delete|Rate|Record|Update)\w*\(\)/, file);
    }
  }
});

test("after no answer to a cancel, the ride or ticket is read again: the cancel may have arrived", () => {
  const trip = read("../app/trip/[id].tsx");
  assert.match(trip, /if \(failure\.kind === "invalid" \|\| failure\.kind === "unknown"\) refetch\(\);/);
  assert.match(trip, /visible=\{cancelVisible && trip\?\.status !== "cancelled"\}/);
  const ticket = read("../app/reservation/[id].tsx");
  assert.match(ticket, /onError: \(error\) => \{[\s\S]*?query\.refetch\(\);\s*if \(status === 409\) setCancelOpen\(false\);/);
  assert.match(ticket, /visible=\{cancelOpen && ticket\?\.status !== "cancelled"\}/);
});

test("after no answer to a booking, the rides are read again: it may have been booked", () => {
  const send = read("../components/OnDemandBookingScreen.tsx").match(/const sendBooking = [\s\S]*?\n  \};/)?.[0] ?? "";
  assert.match(send, /onError: \(error: unknown\) => \{[\s\S]*?queryClient\.invalidateQueries\(\{ queryKey: getListTripsQueryKey\(\) \}\);/);
});
