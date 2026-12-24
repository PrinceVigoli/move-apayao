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

test("a cancel without an answer does not say 'Could not cancel' over a ride that reads as cancelled", () => {
  const part = (path: string, from: string) => {
    const text = read(path);
    const start = text.indexOf("onError", text.indexOf(from));
    return text.slice(start, text.indexOf('"Could not cancel"', start));
  };
  const trip = part("../app/trip/[id].tsx", "cancelTrip.mutate(");
  assert.match(
    trip,
    /failure\.kind === "unknown" &&\s*queryClient\.getQueryData<TripResponse>\(getGetTripQueryKey\(tripId\)\)\?\.trip\.status === "cancelled"\s*\) \{\s*cancelKey\.current = null;\s*setCancelVisible\(false\);\s*refreshTrip\(\);\s*return;/,
  );
  // Without an answer nobody knows yet: the screen behind it will show it.
  // Also when a second try finds no signal, until the server says how it is.
  const lost = (client: string, key: string) => new RegExp(
    `if \\(mayHaveWorked\\(error, wasDisconnected\\)\\) unansweredAt\\.current = Date\\.now\\(\\);\\s*` +
    `const answeredAt = ${client}\\.getQueryState\\(${key}\\)\\?\\.dataUpdatedAt \\?\\? 0;\\s*` +
    "if \\(gotNoReply\\(error\\) && unansweredAt\\.current > answeredAt\\) \\{\\s*Alert\\.alert\\(NO_ANSWER_TITLE, NO_ANSWER_CANCEL\\);\\s*return;\\s*\\}",
  );
  assert.match(trip, lost("queryClient", "getGetTripQueryKey\\(tripId\\)"));
  const ticket = part("../app/reservation/[id].tsx", "cancel.mutate(");
  assert.match(ticket, lost("client", "getGetFixedLoopReservationQueryKey\\(id\\)"));
  for (const [path, from] of [["../app/trip/[id].tsx", "cancelTrip.mutate("], ["../app/reservation/[id].tsx", "cancel.mutate("]] as const) {
    const text = read(path);
    const asked = text.lastIndexOf("const wasDisconnected = isDeviceDisconnected();", text.indexOf(from));
    assert.ok(asked > 0, `${path}: read before it is sent`);
  }
  assert.match(
    ticket,
    /\(status === undefined \|\| gotNoReply\(error\)\) &&\s*client\.getQueryData<typeof query\.data>\(getGetFixedLoopReservationQueryKey\(id\)\)\?\.reservation\.status === "cancelled"\s*\) \{\s*setCancelOpen\(false\);\s*client\.invalidateQueries\(\{ queryKey: getListMyFixedLoopReservationsQueryKey\(\) \}\);\s*return;/,
  );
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
