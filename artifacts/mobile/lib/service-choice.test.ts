import assert from "node:assert/strict";
import { test } from "node:test";
import { HOME_SERVICE_CARDS, homeCardAccessibilityLabel } from "./home-cards";
import { parseServiceChoice } from "./service-choice";

test("parseServiceChoice reads old 'trike' as c-trike", () => {
  assert.deepEqual(
    ["ejeep", "etrike", "ctrike", "trike"].map(parseServiceChoice),
    ["ejeep", "etrike", "ctrike", "ctrike"],
  );
  assert.deepEqual(
    [null, undefined, "", "bus"].map(parseServiceChoice),
    [null, null, null, null],
  );
});

test("home cards use the contract copy", () => {
  assert.deepEqual(
    HOME_SERVICE_CARDS.map((c) => [c.service, c.title, c.description, c.href, c.icon]),
    [
      ["ejeep", "E-jeep", "Timetable · LGU", "/ejeep", "jeepney"],
      ["etrike", "E-trike", "Hop on · LGU", "/etrike", "rickshaw-electric"],
      ["ctrike", "C-trike", "Ride now · Private", "/ctrike", "rickshaw"],
    ],
  );
  assert.equal(homeCardAccessibilityLabel(HOME_SERVICE_CARDS[0], null), "E-jeep. Timetable, LGU");
  assert.equal(
    homeCardAccessibilityLabel(HOME_SERVICE_CARDS[2], "ctrike"),
    "C-trike. Ride now, Private. Last used",
  );
});
