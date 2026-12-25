import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { customFetch, setReadTimeout } from "@workspace/api-client-react";
import { isOfflineFailure } from "./offline-errors";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  setReadTimeout(null);
});

/** A dead connection: no answer, and no error until the request is given up. */
function deadLine(): (AbortSignal | null | undefined)[] {
  const signals: (AbortSignal | null | undefined)[] = [];
  globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
    signals.push(init?.signal);
    return new Promise((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    });
  }) as typeof fetch;
  return signals;
}

test("a question without an answer is given up, and counts as no signal", async () => {
  const signals = deadLine();
  setReadTimeout(5);
  await assert.rejects(customFetch("https://x/api/trips"), (error) => isOfflineFailure(error));
  assert.equal(signals[0]?.aborted, true);
});

test("a request that React Query stops is no lost signal", async () => {
  deadLine();
  setReadTimeout(60_000);
  const page = new AbortController();
  const asked = customFetch("https://x/api/trips", { signal: page.signal });
  page.abort();
  await assert.rejects(asked, (error) => (error as Error).name === "AbortError" && !isOfflineFailure(error));
});

test("an answer in time comes through, also the server's no", async () => {
  setReadTimeout(60_000);
  const json = (status: number, body: unknown) =>
    (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as typeof fetch;
  globalThis.fetch = json(200, { trips: [] });
  assert.deepEqual(await customFetch("https://x/api/trips"), { trips: [] });
  globalThis.fetch = json(404, { error: "Route not found" });
  await assert.rejects(customFetch("https://x/api/etrike/routes/9"), (error) => (error as { status?: number }).status === 404);
});

test("what is sent has the limit of its own page, and the website has none", async () => {
  const signals = deadLine();
  setReadTimeout(5);
  void customFetch("https://x/api/trips", { method: "POST", body: "{}" }).catch(() => undefined);
  setReadTimeout(null);
  void customFetch("https://x/api/trips").catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(signals, [undefined, undefined]);
});

test("the app sets the limit before its first question", () => {
  const layout = readFileSync(new URL("../app/_layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /setBaseUrl\(API_BASE_URL\);[\s\S]*?setReadTimeout\(30_000\);[\s\S]*?new QueryClient\(/);
});
