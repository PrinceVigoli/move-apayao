import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { forgetTripsOfThisRun, loadedLiveTrip, noteTripLoaded } from "./trips-this-run";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const trip = (status: string) => ({ id: 7, status });

test("a live trip that another screen loaded in this app run counts at once", () => {
  forgetTripsOfThisRun();
  // Only on the phone from an earlier run: never.
  assert.equal(loadedLiveTrip("ana", 7, trip("accepted")), undefined);
  noteTripLoaded("ana", 7);
  for (const status of ["accepted", "arrived", "in_progress"]) {
    assert.equal(loadedLiveTrip("ana", 7, trip(status))?.status, status);
  }
  // An offer, or a trip that is over, waits for the server's answer.
  for (const status of ["matched", "completed", "cancelled"]) assert.equal(loadedLiveTrip("ana", 7, trip(status)), undefined);
  assert.equal(loadedLiveTrip("ana", 8, { id: 8, status: "accepted" }), undefined, "another trip");
  assert.equal(loadedLiveTrip("ana", 7, undefined), undefined);
});

test("never another account's trip, nor one from before a sign-out", () => {
  forgetTripsOfThisRun();
  noteTripLoaded("ana", 7);
  assert.equal(loadedLiveTrip("ben", 7, trip("accepted")), undefined);
  assert.equal(loadedLiveTrip(null, 7, trip("accepted")), undefined);
  forgetTripsOfThisRun();
  assert.equal(loadedLiveTrip("ana", 7, trip("accepted")), undefined);
  noteTripLoaded(null, 7);
  assert.equal(loadedLiveTrip(null, 7, trip("accepted")), undefined);
});

test("wiring: the trip page notes it, the navigation page uses it, a sign-out forgets it", () => {
  const page = read("../app/trip/[id].tsx");
  // The trip page's own rule stays: offers and actions need its own answer.
  assert.match(page, /const sessionTrip = useSessionData\(tripQuery, !!tripId\)\?\.trip;\s*useNoteTripLoaded\(tripId, sessionTrip\);/);
  const nav = read("../app/trip/[id]/navigate.tsx");
  assert.match(nav, /const sessionTrip =\s*useSessionData\(tripQuery, enabled\)\?\.trip \?\?\s*\(enabled \? loadedLiveTrip\(user\?\.id, tripId, tripQuery\.data\?\.trip\) : undefined\);/);
  assert.match(read("../hooks/useResumeNavigation.ts"), /if \(decision !== "resume"\) return;\s*noteTripLoaded\(userId, nav\.tripId\);/);
  const auth = read("../contexts/AuthContext.tsx");
  assert.equal(auth.match(/resetChatSession\(\);\s*forgetTripsOfThisRun\(\);/g)?.length, 2, "sign-out and an ended session");
});

test("navigation: a server that does not answer is said, after a moment", () => {
  const nav = read("../app/trip/[id]/navigate.tsx");
  // No trip at all: the words for no signal, also while the phone has a network.
  assert.match(nav, /const tripView = useDataView\(\{ \.\.\.tripQuery, data: sessionTrip \}\);/);
  assert.match(nav, /\} else if \(\(offline \|\| tripView === "no_signal"\) && !desiredLeg\) \{\s*bannerIcon = "wifi-off";\s*bannerText = "No signal\. Your trip loads when it's back\.";/);
  // The first route request without an answer already shows the card, not only the third.
  const fetchRoute = nav.slice(nav.indexOf("const fetchRoute = async"), nav.indexOf("const fetchRouteRef"));
  assert.match(fetchRoute, /const late =\s*reason === "leg"\s*\? setTimeout\(\(\) => \{\s*if \(mountedRef\.current && desiredLegRef\.current === leg\) setFailedLeg\(leg\);\s*\}, NO_ANSWER_MS\)\s*: undefined;/);
  assert.match(fetchRoute, /\} finally \{\s*clearTimeout\(limit\);\s*clearTimeout\(late\);/);
});
