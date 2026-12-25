import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FAQ_GROUPS, searchFaq } from "./faq";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const items = FAQ_GROUPS.flatMap((group) => group.items);
const text = items.map((item) => [item.q, item.a, ...(item.keywords ?? [])].join(" ")).join("\n");
const found = (query: string) => searchFaq(query, null).flatMap((group) => group.items.map((item) => item.id));

test("the answers are grouped by ride, then account", () => {
  assert.deepEqual(FAQ_GROUPS.map((group) => [group.id, group.title, group.items.length]), [
    ["ejeep", "E-jeep", 6],
    ["etrike", "E-trike", 4],
    ["ctrike", "C-trike", 6],
    ["account", "Account", 5],
  ]);
  assert.equal(new Set(items.map((item) => item.id)).size, items.length, "ids are unique");
});

test("the answers follow the new rules", () => {
  assert.doesNotMatch(text, /\bPINs?\b/i);
  assert.doesNotMatch(text, /pilot|map downloaded|Google Maps/i);
  const answer = (id: string) => items.find((item) => item.id === id)?.a ?? "";
  assert.match(answer("ejeep-stop"), /anywhere along the e-jeep's route/);
  assert.match(answer("ejeep-stop"), /choose a stop/);
  // The map asks for the place to get on first, then for the place to get off.
  assert.match(answer("ejeep-stop"), /choose where you get on and off/);
  // The tap on Home only opens the map: the driver gets the place with the reservation.
  assert.match(answer("ejeep-stop"), /“Confirm reservation”\. Only then can the driver see you\./);
  assert.match(answer("ctrike-fare"), /where the driver is, to your pickup, then to where you're going/);
  assert.match(answer("ctrike-fare-change"), /more than ₱10 above/);
  assert.match(answer("ctrike-fare-change"), /30 seconds, the ride is kept/);
  assert.match(answer("ctrike-driver"), /There is no code to give/);
});

test("the answers use the names that are on the buttons", () => {
  const answer = (id: string) => items.find((item) => item.id === id)!;
  const both = (name: string, id: string, ...files: string[]) => {
    assert.ok((answer(id).q + answer(id).a).includes(name), `${id}: ${name}`);
    assert.ok(files.some((file) => read(file).includes(name)), `on a screen: ${name}`);
  };
  both("Pick me up here", "ejeep-stop", "./home-popup.ts");
  both("Review reservation", "ejeep-stop", "../components/FixedLoopBookingScreen.tsx");
  both("Confirm reservation", "ejeep-stop", "../components/FixedLoopBookingScreen.tsx");
  // Which of the three shows depends on whether the e-jeep is running and has a road line.
  both("Reserve a seat", "ejeep-reserve", "./home-popup.ts");
  both("Choose a stop", "ejeep-reserve", "./home-popup.ts");
  both("See the e-jeep timetable", "ejeep-reserve", "./home-view.ts");
  // The sheet on Home has no fare: it is one tap further.
  both("See the stops", "etrike-routes", "./home-view.ts");
  assert.match(answer("etrike-routes").a, /Tap “See the stops” for the fare\./);
  both("I'm waiting here", "etrike-wait", "../components/EtrikeWaitPanel.tsx");
  both("Where to?", "ctrike-book", "./home-view.ts");
  both("Go here by c-trike", "ctrike-book", "./home-popup.ts");
  both("Book a ride", "ctrike-book", "./fare-view.ts");
  both("Report a ride issue", "account-report", "../app/(tabs)/profile.tsx");
  both("Send feedback", "account-report", "../app/(tabs)/profile.tsx");
  // The report page has only an accident, a flooded road and a vehicle: the rest goes to support.
  both("Contact support", "account-report", "../app/(tabs)/profile.tsx");
  assert.match(answer("account-report").a, /lost item, the fare or the driver, tap “Contact support”/);
  both("Privacy & security", "account-delete", "../app/(tabs)/profile.tsx");
  both("Delete account and personal data", "account-delete", "../app/account.tsx");
});

test("search ignores hyphens, case, accents and apostrophes", () => {
  const hop = found("e-jeep stop");
  assert.ok(hop.includes("ejeep-stop"));
  assert.deepEqual(found("e jeep stop"), hop);
  assert.deepEqual(found("  EJEEP   Stop "), hop);
  assert.deepEqual(found("é-jeep stóp"), hop);
  assert.ok(found("dont answer").includes("ctrike-fare-change"));
  assert.ok(found("don’t answer").includes("ctrike-fare-change"));
});

test("every word must match, and a keyword finds its answer", () => {
  assert.ok(found("discount").includes("etrike-discount"));
  const [first] = searchFaq("gcash", null);
  assert.equal(first?.items[0]?.id, "ejeep-pay", "gcash is only a keyword");
  assert.ok(!items.some((item) => /gcash/i.test(item.q + item.a)));
  assert.deepEqual(found("discount zebra"), []);
});

test("a ride's own name finds its answers", () => {
  assert.ok(found("c-trike cancel").includes("ctrike-cancel"));
});

test("no match gives an empty list, and no words gives the whole group", () => {
  assert.deepEqual(searchFaq("zebra", null), []);
  assert.deepEqual(searchFaq(" - ", null).map((group) => group.group), ["ejeep", "etrike", "ctrike", "account"]);
  assert.deepEqual(searchFaq("", "etrike").map((group) => [group.group, group.items.length]), [["etrike", 4]]);
});

// Source checks: these screens need React Native, which node cannot load.
test("Profile shows Help & safety above Account, with the FAQ first", () => {
  const profile = read("../app/(tabs)/profile.tsx");
  const at = (needle: string) => {
    const index = profile.indexOf(needle);
    assert.notEqual(index, -1, needle);
    return index;
  };
  const order = [
    'title="Help & safety"',
    'title="Common questions (FAQ)"',
    'title="Contact support"',
    'title="Report a ride issue"',
    'title="Send feedback"',
    'title="Account"',
    'title="Edit profile"',
    'title="Privacy & security"',
    'title="Legal"',
    'title="Sign out"',
  ].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(profile, /router\.push\("\/faq"/);
});

test("the FAQ is a registered screen that needs no signal", () => {
  assert.match(read("../app/_layout.tsx"), /name="faq"/);
  const screen = read("../app/faq.tsx");
  assert.match(screen, /No answer found\. Try another word, or contact support\./);
  assert.doesNotMatch(screen, /api-client-react/);
  assert.match(screen, /selectable/);
  // As drawn: it opens on the e-jeep questions; typing searches every group.
  assert.match(screen, /useState<FaqGroupId \| null>\("ejeep"\)/);
  assert.match(screen, /setQuery\(text\);[\s\S]*?setGroup\(null\);/);
});

test("a phone without an email app shows the address", () => {
  const legal = read("../lib/legal.ts");
  assert.match(legal, /openSupportEmail\(\)[\s\S]*?\.catch\(\(\) => Alert\.alert\(`Email us at \$\{SUPPORT\.email\}`\)\)/);
  for (const path of ["../app/(tabs)/profile.tsx", "../app/faq.tsx"]) {
    assert.match(read(path), /onPress=\{contactSupport\}/, path);
  }
});
