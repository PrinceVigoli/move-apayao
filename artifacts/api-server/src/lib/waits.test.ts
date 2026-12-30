import assert from "node:assert/strict";
import test from "node:test";
import { APAYAO_MUNICIPALITIES, type EmergencyPhoneKind } from "@workspace/db";
import { gather, missingEmergencyNumbers, townsWithoutOffice } from "./waits";

const EVERY_TOWN = [...APAYAO_MUNICIPALITIES];
const saved = (...areas: string[]) => areas.map((area) => ({ area, phone: "09170000001" }));
const savedFor = (kind: EmergencyPhoneKind, ...areas: string[]) => saved(...areas).map((row) => ({ ...row, kind }));

test("the drivers of a town can't call the office while neither their town nor the province has a number", () => {
  assert.deepEqual(townsWithoutOffice([], EVERY_TOWN), EVERY_TOWN);
  assert.deepEqual(townsWithoutOffice(saved("Santa Marcela", "Luna"), EVERY_TOWN), ["Calanasan", "Conner", "Flora", "Kabugao", "Pudtol"]);
  assert.deepEqual(townsWithoutOffice(saved("province"), EVERY_TOWN), [], "every town uses the number of the province");
  // A town admin asks about one town: the number of a neighbour helps nobody there.
  assert.deepEqual(townsWithoutOffice(saved("Flora"), ["Luna"]), ["Luna"]);
  assert.deepEqual(townsWithoutOffice(saved("Luna"), ["Luna"]), []);
});

test("each kind of emergency number is looked at alone, and one that is there for every town is not named", () => {
  assert.deepEqual(missingEmergencyNumbers([], ["Luna"]), [
    { kind: "police", towns: ["Luna"] },
    { kind: "rescue", towns: ["Luna"] },
    { kind: "hospital", towns: ["Luna"] },
  ]);
  const rows = [...savedFor("hospital", ...EVERY_TOWN), ...savedFor("rescue", "Luna", "Conner"), ...savedFor("police", "province")];
  assert.deepEqual(missingEmergencyNumbers(rows, EVERY_TOWN), [
    { kind: "rescue", towns: ["Calanasan", "Flora", "Kabugao", "Pudtol", "Santa Marcela"] },
  ]);
  assert.deepEqual(missingEmergencyNumbers(rows, ["Luna"]), []);
});

/** Hears of the parts without an answer, as "name: reason". */
function log() {
  const lines: string[] = [];
  return { lines, failed: (part: string, error: unknown) => { lines.push(`${part}: ${(error as Error).message}`); } };
}
/** Long enough for everything that needs no timer. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("the parts are asked one after the other, and each answer stands under its name", async () => {
  const { lines, failed } = log();
  let running = 0;
  const part = <T>(answer: T) => async () => {
    assert.equal(++running, 1, "two parts at once");
    await settle();
    running -= 1;
    return answer;
  };
  const answers = await gather({ reports: part({ count: 2 }), rides: part({ count: 0 }), trackers: part("none") }, { budgetMs: 1_000, failed });
  assert.deepEqual(answers, { reports: { count: 2 }, rides: { count: 0 }, trackers: "none" });
  assert.deepEqual(lines, []);
});

test("a part that fails is null and named, and the parts behind it are still asked", async () => {
  const { lines, failed } = log();
  const answers = await gather(
    {
      reports: async () => { throw new Error("the table is gone"); },
      // Fails before there is anything to wait for.
      rides: (): Promise<number> => { throw new Error("no connection"); },
      feedback: async () => 4,
    },
    { budgetMs: 1_000, failed },
  );
  assert.deepEqual(answers, { reports: null, rides: null, feedback: 4 });
  assert.deepEqual(lines, ["reports: the table is gone", "rides: no connection"]);
});

test("the parts share one budget: when it is used up, the one that hangs is null and the ones behind it are not started", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { lines, failed } = log();
  const started: string[] = [];
  let failLater = (_error: Error) => {};
  let done = false;
  const gathering = gather(
    {
      slow: () => new Promise<string>((resolve) => { setTimeout(() => resolve("after 3 seconds"), 3_000); }),
      hangs: () => new Promise<string>((_resolve, reject) => { started.push("hangs"); failLater = reject; }),
      behind: async () => { started.push("behind"); return 1; },
      last: async () => { started.push("last"); return 2; },
    },
    { budgetMs: 5_000, failed },
  ).finally(() => { done = true; });

  t.mock.timers.tick(3_000);
  await settle();
  t.mock.timers.tick(1_999);
  await settle();
  assert.deepEqual([started, done], [["hangs"], false], "one more moment for the part that hangs");
  t.mock.timers.tick(1);
  assert.deepEqual(await gathering, { slow: "after 3 seconds", hangs: null, behind: null, last: null });
  assert.deepEqual(started, ["hangs"]);

  // The database gives up later. Nobody listens any more, and that must not stop the server.
  failLater(new Error("canceling statement due to statement timeout"));
  await settle();
  assert.deepEqual(lines, ["hangs: no answer in time"]);
});

test("answers that came in time leave no timer behind", async () => {
  const timers = () => process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;
  const before = timers();
  await gather({ reports: async () => 1, rides: async () => { throw new Error("no"); }, trackers: async () => 3 }, { budgetMs: 60_000, failed() {} });
  assert.equal(timers(), before);
});
