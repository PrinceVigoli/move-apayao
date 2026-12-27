/** What an LGU screen may show about data it asked for (release 2, D17). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dataView, heldView, noAnswerRetryMs, noAnswerYet, NO_ANSWER_MS, type DataQuery } from "./lgu-signal";

const networkError = new TypeError("Network request failed");
const httpError = (status: number) => Object.assign(new Error("x"), { status, data: null });
const q = (over: Partial<DataQuery> = {}): DataQuery => ({
  data: undefined,
  isError: false,
  error: null,
  fetchStatus: "idle",
  ...over,
});

test("a paused request is never loading, and never nothing here", () => {
  // React Query pauses without signal: no error, not fetching, still pending.
  assert.equal(dataView(q({ fetchStatus: "paused" }), false), "no_signal");
  assert.equal(dataView(q({ fetchStatus: "paused" }), true), "no_signal");
  for (const data of [{ runs: [1] }, { runs: [] }]) {
    // An old empty list is still old: "nothing here" is only for a fresh one.
    assert.equal(dataView(q({ data, fetchStatus: "paused" }), false), "saved");
  }
});

test("the phone has no signal: saved, or no signal, whatever the request says", () => {
  assert.equal(dataView(q({ data: {}, fetchStatus: "idle" }), true), "saved");
  assert.equal(dataView(q({ data: {}, fetchStatus: "fetching" }), true), "saved");
  assert.equal(dataView(q({ fetchStatus: "fetching" }), true), "no_signal");
  assert.equal(dataView(q({ fetchStatus: "idle" }), true), "no_signal");
});

test("a request that never reached the server counts as no signal", () => {
  assert.equal(dataView(q({ isError: true, error: networkError }), false), "no_signal");
  assert.equal(dataView(q({ data: {}, isError: true, error: networkError }), false), "saved");
  // A timeout has no HTTP status either.
  const timeout = Object.assign(new Error("aborted"), { name: "AbortError" });
  assert.equal(dataView(q({ data: {}, isError: true, error: timeout }), false), "saved");
  assert.equal(dataView(q({ isError: true, error: timeout }), false), "no_signal");
});

test("the server said no: an error without data, the loaded data with it", () => {
  assert.equal(dataView(q({ isError: true, error: httpError(500) }), false), "error");
  assert.equal(dataView(q({ isError: true, error: httpError(403) }), false), "error");
  assert.equal(dataView(q({ data: {}, isError: true, error: httpError(500) }), false), "fresh");
});

test("trying again without signal does not flash 'loading' every time", () => {
  assert.equal(heldView("no_signal", "loading"), "no_signal");
  assert.equal(heldView("no_signal", "fresh"), "fresh");
  assert.equal(heldView("no_signal", "error"), "error");
  assert.equal(heldView(null, "loading"), "loading");
  assert.equal(heldView("error", "loading"), "loading", "a tap on Try again is seen");
});

test("a request that hangs on a weak signal counts as no signal after a while", () => {
  // The phone says it is connected, and waits for an answer for minutes.
  assert.ok(NO_ANSWER_MS >= 10_000 && NO_ANSWER_MS <= 15_000);
  const asking = q({ fetchStatus: "fetching" });
  assert.equal(noAnswerYet(asking, false), false, "just asked");
  assert.equal(noAnswerYet(asking, true), true);
  // A server that answers with errors is there, however long the tries take.
  assert.equal(noAnswerYet({ ...asking, failureReason: httpError(502) }, true), false);
  assert.equal(noAnswerYet({ ...asking, failureReason: networkError }, true), true);
  // The answer came.
  assert.equal(noAnswerYet(q({ data: {}, fetchStatus: "idle" }), true), false);
  // Old counts are not live, and a saved route may show.
  assert.equal(dataView(q({ data: {}, fetchStatus: "fetching" }), noAnswerYet(asking, true)), "saved");
  assert.equal(dataView(asking, noAnswerYet(asking, true)), "no_signal");
});

test("wiring: every LGU view uses that limit, the Charging tab too", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const hook = read("../hooks/useDataView.ts");
  assert.match(hook, /setTimeout\(\(\) => setLate\(true\), NO_ANSWER_MS\)/);
  assert.match(hook, /clearTimeout\(timer\);\s*setLate\(false\);/, "each request gets its own time");
  assert.match(hook, /const noAnswer = useNoAnswer\(query\);/);
  assert.match(hook, /dataView\(query, deviceOffline \|\| noAnswer\)/);
  assert.match(read("../app/(tabs)/charging.tsx"), /const offline = useNoAnswer\(query\) \|\| deviceOffline;/);
});

test("a request that got no answer is tried again by itself; a refusal is not", () => {
  const failed = { data: undefined, status: "error", error: networkError };
  assert.equal(noAnswerRetryMs(failed), 15_000);
  assert.equal(noAnswerRetryMs({ ...failed, error: httpError(500) }), false);
  assert.equal(noAnswerRetryMs({ ...failed, data: {} }), false);
  assert.equal(noAnswerRetryMs({ data: undefined, status: "pending", error: null }), false);
});

test("fresh and loading", () => {
  assert.equal(dataView(q({ data: { assignment: null } }), false), "fresh");
  assert.equal(dataView(q({ data: {}, fetchStatus: "fetching" }), false), "fresh");
  assert.equal(dataView(q({ fetchStatus: "fetching" }), false), "loading");
  assert.equal(dataView(q({ fetchStatus: "idle" }), false), "loading");
  assert.equal(dataView(q({ data: null, fetchStatus: "fetching" }), false), "loading");
});
