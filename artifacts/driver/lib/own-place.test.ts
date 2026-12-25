/** The driver's own place on the Charging tab, read again each time the tab comes into view (D8). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nextPlace, placeReader, type Place, type PlacePhone } from "./own-place";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
/** `m` metres north of a place in Luna. */
const at = (m: number): Place => ({ lat: 18.3 + m / 111_194.93, lon: 121.3 });
const MORNING = at(0);
const AFTERNOON = at(12_000);
/** Lets everything that is ready go on. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

function reader(phone: Partial<PlacePhone>) {
  const found: Place[] = [];
  const asked: string[] = [];
  const read = placeReader(
    {
      granted: async (ask) => {
        asked.push(ask ? "asks the driver" : "looks");
        return phone.granted ? phone.granted(ask) : true;
      },
      current: async (ask) => {
        asked.push(ask ? "may ask to turn on location" : "position");
        return phone.current ? phone.current(ask) : MORNING;
      },
    },
    (place) => found.push(place),
  );
  return { read, found, asked };
}

test("a parked vehicle stays at its place, though the phone says a little different each time", () => {
  assert.equal(nextPlace(null, MORNING), MORNING);
  // The very same object: nothing loads and no map moves.
  assert.equal(nextPlace(MORNING, at(30)), MORNING);
  assert.deepEqual(nextPlace(MORNING, at(60)), at(60));
  assert.equal(nextPlace(MORNING, AFTERNOON), AFTERNOON);
});

test("each reading gives the place of now, and one that fails gives nothing", async () => {
  const answers = [async () => MORNING, async () => Promise.reject(new Error("no fix")), async () => AFTERNOON];
  const r = reader({ current: () => answers.shift()!() });
  await r.read();
  await assert.rejects(r.read());
  assert.deepEqual(r.found, [MORNING], "the last good place is the last one found");
  await r.read();
  assert.deepEqual(r.found, [MORNING, AFTERNOON]);
});

test("only the first reading may ask the driver something", async () => {
  // A question of Android covers the page. A page that comes back reads again, so it would ask for ever.
  const r = reader({ granted: async () => false });
  await assert.rejects(r.read());
  await assert.rejects(r.read());
  assert.deepEqual(r.asked, ["asks the driver", "looks"]);
  const allowed = reader({});
  await allowed.read();
  await allowed.read();
  assert.deepEqual(allowed.asked, ["asks the driver", "may ask to turn on location", "looks", "position"]);
});

test("one reading at a time: the page opens and comes into view at the same moment", async () => {
  const r = reader({});
  await Promise.all([r.read(), r.read()]);
  assert.deepEqual(r.found, [MORNING]);
  await r.read();
  assert.equal(r.found.length, 2);
});

test("without a fix nobody waits longer than 8 seconds, and a late one still counts", { timeout: 5_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let answer: (place: Place) => void = () => {};
  const r = reader({ current: () => new Promise((resolve) => (answer = resolve)) });
  let over = false;
  const reading = r.read().catch(() => undefined).then(() => (over = true));
  await settle();
  t.mock.timers.tick(7_999);
  await settle();
  assert.equal(over, false);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(over, true);
  await reading;
  answer(AFTERNOON);
  await settle();
  assert.deepEqual(r.found, [AFTERNOON]);
});

test("wiring: the hook loads only until the first reading is over, and the last good place stays", () => {
  const hook = read("../hooks/useLocation.ts");
  assert.match(hook, /setPlace\(\(known\) => nextPlace\(known, now\)\)/);
  assert.match(hook, /isFallback: !place,/);
  assert.doesNotMatch(hook, /setLoading\(true\)|setPlace\(null\)/);
  assert.match(hook, /mayShowUserSettingsDialog: ask/);
  assert.match(hook, /ask\s*\? await Location\.requestForegroundPermissionsAsync\(\)\s*: await Location\.getForegroundPermissionsAsync\(\)/);
});
