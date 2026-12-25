/** A list shows how things are now each time the driver comes back to it (F26). */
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

test("trips, earnings and the e-jeep driver's work do that", () => {
  assert.match(read("app/(tabs)/trips.tsx"), /useRefetchOnReturn\(\(\) => refetch\(\{ cancelRefetch: false \}\)\);/);
  // Earnings: every page of trips that is open.
  assert.match(read("app/(tabs)/earnings.tsx"), /useRefetchOnReturn\(refresh\);/);
  assert.match(
    read("components/WorkSummaryCard.tsx"),
    /useRefetchOnReturn\(\(\) => query\.refetch\(\{ cancelRefetch: false \}\), enabled\);/,
  );
});

test("the pull spinner shows for a pull only, not each time a tab opens", () => {
  for (const file of ["app/(tabs)/trips.tsx", "app/(tabs)/earnings.tsx", "app/(tabs)/charging.tsx"]) {
    const source = read(file);
    assert.match(source, /<RefreshControl refreshing=\{pull\.refreshing\} onRefresh=\{pull\.onRefresh\}/, file);
    assert.match(source, /const pull = usePullToRefresh\(/, file);
  }
});
