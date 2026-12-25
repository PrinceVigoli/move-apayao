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

test("the e-trike page asks at once how the wait and the e-trikes are, not after the next ten seconds", () => {
  assert.match(
    read("app/etrike/[id].tsx"),
    /useRefetchOnReturn\(\(\) => \{\s*void waitQuery\.refetch\(\{ cancelRefetch: false \}\);\s*void routeQuery\.refetch\(\{ cancelRefetch: false \}\);\s*\}, validId\);/,
  );
});

test("a push about an e-trike wait or a cancelled e-jeep trip fetches it again, tapped or not", () => {
  const push = read("hooks/usePushNotifications.ts");
  const refresh = push.match(/const refresh = \(data: unknown\) => \{[\s\S]*?\n {4}\};/)?.[0] ?? "";
  assert.match(refresh, /const old = notificationRefreshes\(data\);/);
  assert.match(refresh, /if \(old === "wait"\) \{?\s*void queryClient\.invalidateQueries\(\{ queryKey: getGetCurrentEtrikeWaitQueryKey\(\) \}\);/);
  // The lists and every ticket: all their keys begin with the path of the list.
  assert.match(
    refresh,
    /if \(old === "reservations"\) \{[\s\S]*?const path = getListMyFixedLoopReservationsQueryKey\(\)\[0\];\s*void queryClient\.invalidateQueries\(\{ predicate: \(query\) => String\(query\.queryKey\[0\]\)\.startsWith\(path\) \}\);/,
  );
  // Tapped while its page is in front: no second copy of it. The app is open: at once.
  assert.match(push, /if \(isRouteOnScreen\(route, pathnameRef\.current\)\) \{\s*(\/\/[^\n]*\s*)?refresh\(data\);[\s\S]*?return;\s*\}\s*router\.push\(route as never\);/);
  assert.match(
    push,
    /addNotificationReceivedListener\(\(notification\) => \{\s*const data = notification\.request\.content\.data;\s*refresh\(data\);/,
  );
});

test("My rides already did", () => {
  assert.match(read("app/(tabs)/rides.tsx"), /<ActiveRideCards \/>/);
  const rides = read("hooks/useActiveRide.ts");
  assert.match(rides, /const visible = useScreenVisible\(\);/);
  assert.match(rides, /refresh\(\);\n {4}const timer = setInterval\(refresh, ACTIVE_RIDE_POLL_MS\);[\s\S]*?\[visible, isAuthenticated\]/);
});
