/** A sheet lies over every page of the app, so it must go when another page comes in front. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const page = read("../app/trip/[id].tsx");
const directions = read("../app/trip/[id]/navigate.tsx");
const sheets = (source: string) => source.match(/<(?:BottomSheet|Modal|PickupCodeSheet|FinishTripSheet)\b[\s\S]*?(?=>\n|\/>)/g) ?? [];

test("no sheet of the ride's pages lies over a new ride request", () => {
  const hook = read("../hooks/useFinishTrip.ts");
  assert.match(hook, /visible: inFront && asked && \(inProgress \|\| busy\),/);
  assert.equal(sheets(page).length, 5);
  for (const sheet of sheets(page)) {
    assert.match(sheet, /visible=\{inFront && |hidden=\{!inFront\}|\{\.\.\.finish\.sheet\}/, sheet);
  }
  assert.equal(sheets(directions).length, 2);
  for (const sheet of sheets(directions)) assert.match(sheet, /visible=\{inFront && |\{\.\.\.finish\.sheet\}/, sheet);
  // The reasons to decline, when an older request is still open under the new one.
  assert.match(page, /<RideOfferPanel\n[\s\S]*?inFront=\{inFront\}/);
  assert.match(read("../components/RideOfferPanel.tsx"), /visible=\{inFront && declineOpen && secondsLeft > 0\}/);
});

test("the app in the background is not another page: the sheet is there after a call", () => {
  const hook = read("../hooks/usePageInFront.ts");
  assert.match(hook, /useFocusEffect\(\s*useCallback\(\(\) => \{\s*setInFront\(true\);\s*return \(\) => setInFront\(false\);\s*\}, \[\]\),/);
  assert.doesNotMatch(hook, /AppState/);
  for (const source of [page, directions]) assert.match(source, /const inFront = usePageInFront\(\);/);
});

test("the typed code is still there when the driver comes back", () => {
  const sheet = read("../components/trip/PickupCodeSheet.tsx");
  assert.match(sheet, /visible=\{visible && !hidden\}/);
  // Emptied when it opens anew, not when it waits under another page.
  assert.match(sheet, /useEffect\(\(\) => setCode\(""\), \[visible\]\);/);
});

test("the ride's page leaves only while it is in front, and lets the next ride request open first", () => {
  const leave = page.slice(page.indexOf("if (!leaving || !inFront) return;"), page.indexOf("const acceptTrip ="));
  assert.match(leave, /setLeaving\(null\);\s*if \(leaving === "home"\) router\.dismissTo\("\/"\);\s*else router\.back\(\);/);
  assert.match(
    leave,
    /if \(!nextRequest\) return leave\(\);\s*const timer = setTimeout\(leave, NEXT_REQUEST_MS\);\s*return \(\) => clearTimeout\(timer\);\s*\}, \[leaving, inFront, nextRequest, router\]\);/,
  );
  // An ended request that waits under the next one asks the server nothing more.
  assert.match(page, /if \(leaving\) return false;/);
  // Every answer that can come late goes through it.
  for (const [from, to, where] of [
    ["const closeEndedOffer =", "const readErrorStatus =", "home"],
    ["const onCancelled =", "const sendCancel =", "back"],
    ["const onDecline =", "const knownTrip =", "back"],
    ["const rated =", "rateTrip.mutate(", "back"],
  ]) {
    const part = page.slice(page.indexOf(from), page.indexOf(to));
    assert.match(part, new RegExp(`setLeaving\\("${where}"\\);`), from);
    assert.doesNotMatch(part, /router\./, from);
  }
});

test("a request that ended says nothing over the next one and does not stop its buzzing", () => {
  const close = page.slice(page.indexOf("const closeEndedOffer ="), page.indexOf("const readErrorStatus ="));
  assert.match(close, /const \{ front, next \} = around\.current;\s*if \(front\) Vibration\.cancel\(\);/);
  assert.match(close, /if \(!quiet && front && !next\) Alert\.alert\(OFFER_ENDED_TITLE, OFFER_ENDED_MESSAGE\);/);
  // As it is now, also for an answer to Accept or Decline that comes late; set before the request can end.
  const now = page.indexOf("around.current = { front: inFront, next: nextRequest };\n  }, [inFront, nextRequest]);");
  assert.ok(now > 0 && now < page.indexOf("const ended = offerEnded("));
});

test("the directions leave only while they are in front: going back takes away the page on top", () => {
  const leave = directions.slice(directions.indexOf("const exitScreen ="), directions.indexOf("const goHome ="));
  assert.match(leave, /const exitScreen = useCallback\(\(\) => setLeaving\(true\), \[\]\);/);
  assert.match(leave, /if \(!leaving \|\| !inFront \|\| exited\.current\) return;\s*exited\.current = true;[\s\S]*router\.back\(\);/);
  assert.match(leave, /\}, \[leaving, inFront, router, tripId\]\);/);
});
