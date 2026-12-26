/** "Rate the passenger": from Home's line and from the finished ride's page, never by itself. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ratePassengerPath } from "./finished-ride";
import { canRatePassenger } from "./passenger-rating";

const page = readFileSync(new URL("../app/trip/[id].tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const trip = (status: string) => ({ status });

test("a finished ride can be rated once", () => {
  assert.equal(canRatePassenger({ trip: trip("completed"), myRating: null }), true);
  assert.equal(canRatePassenger({ trip: trip("completed") }), true);
  assert.equal(canRatePassenger({ trip: trip("completed"), myRating: { rating: 5, comment: null, tags: [] } }), false);
});

test("not a ride that goes on, was cancelled or was not read yet", () => {
  for (const status of ["matched", "accepted", "arrived", "in_progress", "cancelled"]) {
    assert.equal(canRatePassenger({ trip: trip(status), myRating: null }), false, status);
  }
  assert.equal(canRatePassenger(undefined), false);
});

test("wiring: it opens once from Home's line, and from the button on the finished ride's page", () => {
  assert.equal(ratePassengerPath(7), "/trip/7?rate=1");
  assert.match(page, /const \{ id, rate \} = useLocalSearchParams\(\);/);
  assert.match(page, /const fromHome = rate === "1";/);
  // The answer read now: a copy from the phone does not know of a rating given since.
  assert.match(page, /const canRate = canRatePassenger\(sessionTrip && data\) && !ratingSent;/);
  assert.match(
    page,
    /if \(!fromHome \|\| !canRate \|\| rateOpened\.current\) return;\s*rateOpened\.current = true;\s*setRateVisible\(true\);/,
  );
  assert.match(page, /\{canRate && \(\s*<Button\s+title="Rate passenger"\s+variant="outline"\s+wrap\s+onPress=\{\(\) => setRateVisible\(true\)\}/);
  // Nowhere else: not after "Cash received, finish trip" and not when the ride reads as finished.
  assert.equal(page.match(/setRateVisible\(true\)/g)?.length, 2);
});

test("wiring: it names the passenger", () => {
  const sheet = page.slice(page.indexOf('title="Rate the passenger"'), page.indexOf("style={styles.starsRow}"));
  assert.match(sheet, /<Text style=\{\[styles\.ratedName, \{ color: colors\.foreground \}\]\}>\{passengerName\}<\/Text>/);
});

test("wiring: rated or skipped, back to Home when it was opened from there", () => {
  const sent = page.slice(page.indexOf("const rated = () => {"), page.indexOf("rateTrip.mutate("));
  assert.match(sent, /setRateVisible\(false\);\s*setRatingSent\(true\);\s*invalidate\(\);\s*if \(fromHome\) setLeaving\("back"\);/);
  assert.match(page, /title="Skip"[\s\S]{0,120}setRateVisible\(false\);\s*if \(fromHome\) router\.back\(\);/);
});
