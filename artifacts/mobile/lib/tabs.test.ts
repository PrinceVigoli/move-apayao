import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { PASSENGER_TABS } from "./tabs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("tabs are Home, My rides, Profile", () => {
  assert.deepEqual(
    PASSENGER_TABS.map((t) => [t.name, t.title, t.sf.default, t.feather]),
    [
      ["index", "Home", "house", "home"],
      ["rides", "My rides", "list.bullet.rectangle", "list"],
      ["profile", "Profile", "person", "user"],
    ],
  );
});

// The Classic tab bar adds any file left in app/(tabs) as a tab, so a stray
// trips.tsx or routes.tsx would bring the old Book or Routes tab back.
test("app/(tabs) holds only the tab screens", () => {
  assert.deepEqual(
    readdirSync(new URL("../app/(tabs)/", import.meta.url)).sort(),
    ["_layout.tsx", "index.tsx", "profile.tsx", "rides.tsx"],
  );
});

test("both tab layouts render from PASSENGER_TABS", () => {
  const src = read("../app/(tabs)/_layout.tsx");
  assert.equal(src.match(/PASSENGER_TABS\.map/g)?.length, 2);
  assert.doesNotMatch(src, /"(trips|routes)"/);
});
