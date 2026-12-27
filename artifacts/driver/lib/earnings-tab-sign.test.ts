/** The Earnings tab shows the peso sign, not a dollar. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

const tabs = readFileSync(new URL("../app/(tabs)/_layout.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const signs = createRequire(import.meta.url)(
  "@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/MaterialCommunityIcons.json",
) as Record<string, number>;

test("the Earnings tab shows ₱ in the size and colour of the other signs", () => {
  const earnings = tabs.slice(tabs.indexOf('name="earnings"'), tabs.indexOf('name="profile"'));
  assert.match(earnings, /<MaterialCommunityIcons name="currency-php" size=\{22\} color=\{color\} \/>/);
  assert.ok(signs["currency-php"], "the font has this sign");
  // Every tab: the same size, and the colour of an active or inactive tab.
  assert.equal(tabs.match(/<(Feather|MaterialCommunityIcons) name="[\w-]+" size=\{22\} color=\{color\} \/>/g)?.length, 5);
  assert.doesNotMatch(tabs, /dollar/);
});
