import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the page of a route that was turned off does not flicker while it asks again", () => {
  const page = read("app/etrike/[id].tsx");
  // React Query empties the error when a new try starts; the last answer stays.
  assert.match(
    page,
    /if \(routeQuery\.data\) setOffRoute\(null\);\s*else if \(routeQuery\.error\) setOffRoute\(routeQuery\.error\.status === 404 \? routeId : null\);\s*\}, \[routeQuery\.data, routeQuery\.error, routeId\]\);/,
  );
  assert.match(page, /const notRunning = !validId \|\| \(\(offRoute === routeId \|\| routeQuery\.error\?\.status === 404\) && !offline\);/);
  assert.match(page, /if \(picking && !line && !notRunning && !routeQuery\.isError && /);
});

test("a new status on the ride page also reaches the list that Home's card shows", () => {
  const page = read("app/trip/[id].tsx");
  assert.match(
    page,
    /const status = trip\?\.status;\s*useEffect\(\(\) => \{\s*if \(status\) void queryClient\.invalidateQueries\(\{ queryKey: getListTripsQueryKey\(\) \}\);\s*\}, \[status, queryClient\]\);/,
  );
});
