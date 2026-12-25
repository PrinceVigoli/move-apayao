/** A list shows how things are now each time the passenger comes back to it (F26). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const read = (file: string) => readFileSync(join(import.meta.dirname, "..", file), "utf8").replace(/\r\n/g, "\n");

test("coming back to a page fetches its list again, also from another app", () => {
  const hook = read("hooks/useRefetchOnReturn.ts");
  // Visible: this page is in front and the app is on the screen.
  assert.match(hook, /const visible = useScreenVisible\(\);/);
  assert.match(hook, /if \(visible && enabled\) void latest\.current\(\);\n {2}\}, \[visible, enabled\]\);/);
});

test("trip history and the e-jeep tickets do that", () => {
  assert.match(read("app/history.tsx"), /useRefetchOnReturn\(\(\) => refetch\(\{ cancelRefetch: false \}\)\);/);
  assert.match(read("app/reservations.tsx"), /useRefetchOnReturn\(\(\) => query\.refetch\(\{ cancelRefetch: false \}\)\);/);
});

test("My rides already did", () => {
  assert.match(read("app/(tabs)/rides.tsx"), /<ActiveRideCards \/>/);
  const rides = read("hooks/useActiveRide.ts");
  assert.match(rides, /const visible = useScreenVisible\(\);/);
  assert.match(rides, /refresh\(\);\n {4}const timer = setInterval\(refresh, ACTIVE_RIDE_POLL_MS\);[\s\S]*?\[visible, isAuthenticated\]/);
});
