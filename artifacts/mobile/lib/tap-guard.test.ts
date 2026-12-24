import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DOUBLE_TAP_MS, tapGuard } from "./tap-guard";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("the second tap of a double tap does nothing", () => {
  let now = 1000;
  const allowed = tapGuard(() => now);
  assert.equal(allowed(), true, "the first tap acts at once");
  now += 90;
  assert.equal(allowed(), false);
  now += DOUBLE_TAP_MS - 91;
  assert.equal(allowed(), false);
  now += 1;
  assert.equal(allowed(), true, "a later tap is meant");
});

test("taps on a button that does nothing yet do not lock it for ever", () => {
  let now = 0;
  const allowed = tapGuard(() => now);
  allowed();
  for (let i = 0; i < 5; i++) {
    now += 200;
    allowed();
  }
  now = DOUBLE_TAP_MS * 2 + 1;
  assert.equal(allowed(), true);
});

test("two buttons do not wait for each other", () => {
  const [one, other] = [tapGuard(() => 0), tapGuard(() => 0)];
  assert.deepEqual([one(), other(), one()], [true, true, false]);
});

// Source checks: these need React Native, which node cannot load.
test("the shared buttons and rows take one tap at a time", () => {
  assert.match(read("../components/ui/TapOnce.tsx"), /if \(allowed\(\)\) onPress\(event\)/);
  for (const path of [
    "../components/ui/Button.tsx",
    "../components/ui/ListRow.tsx",
    "../components/ui/Card.tsx",
    "../components/ui/SectionHeader.tsx",
    "../components/ui/InlineNotice.tsx",
    "../components/home/ServiceButton.tsx",
  ]) {
    assert.match(read(path), /<TapOnce\b/, path);
    assert.doesNotMatch(read(path), /<Pressable\b/, path);
  }
});

test("only the plus and minus buttons may be tapped fast", () => {
  assert.match(read("../components/ui/IconButton.tsx"), /const Press = repeats \? Pressable : TapOnce;/);
  for (const path of ["../components/FixedLoopBookingScreen.tsx", "../components/OnDemandBookingScreen.tsx"]) {
    const steppers = read(path).match(/<IconButton\s+icon="(?:minus|plus)"\s+repeats\b/g);
    assert.equal(steppers?.length, 2, path);
  }
});

test("nothing that opens or closes a screen, calls or sends mail is a plain Pressable", () => {
  let screens = 0;
  for (const folder of ["../app", "../components"]) {
    const root = fileURLToPath(new URL(folder, import.meta.url));
    for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".tsx")) continue;
      screens += 1;
      const source = readFileSync(`${root}/${file}`, "utf8");
      // Each opening tag, up to what is inside it.
      for (const [, tag] of source.matchAll(/<Pressable\b([\s\S]*?)(?=<[A-Z/])/g)) {
        assert.doesNotMatch(tag!, /router\.(push|navigate|back|replace)\(|goBack|tel:|handleReset/, file);
      }
    }
  }
  assert.ok(screens > 50, "the files were found");
});
