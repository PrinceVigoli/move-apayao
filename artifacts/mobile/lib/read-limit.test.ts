import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { customFetch, setReadTimeout } from "@workspace/api-client-react";
import { isOfflineFailure } from "./offline-errors";

/** React Native's XMLHttpRequest. Without `answer` it is a dead connection: nothing comes until it is given up. */
class PhoneRequest {
  static last: PhoneRequest;
  timeout = 0;
  aborted = false;
  status = 0;
  responseText = "";
  onload: (() => void) | null = null;
  onabort: (() => void) | null = null;
  constructor() {
    PhoneRequest.last = this;
  }
  open() {}
  setRequestHeader() {}
  send() {}
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  getAllResponseHeaders() {
    return "content-type: application/json\r\n";
  }
  answer(status: number, body: unknown) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
}

const real = { fetch: globalThis.fetch, XMLHttpRequest: globalThis.XMLHttpRequest };
/** What went out with fetch, which has no limit. */
let fetched: (AbortSignal | null | undefined)[] = [];
beforeEach(() => {
  fetched = [];
  Object.assign(globalThis, {
    XMLHttpRequest: PhoneRequest,
    fetch: (_url: unknown, init?: RequestInit) => {
      fetched.push(init?.signal);
      return new Promise(() => undefined);
    },
  });
});
afterEach(() => {
  Object.assign(globalThis, real);
  setReadTimeout(null);
});

test("a question without an answer is given up, and counts as no signal", async () => {
  setReadTimeout(5);
  const asked = customFetch("https://x/api/trips");
  assert.equal(PhoneRequest.last.timeout, 5, "the phone's own limit too: timers stand still behind the lock screen");
  await assert.rejects(asked, (error) => isOfflineFailure(error));
  assert.equal(PhoneRequest.last.aborted, true);
});

test("a request that React Query stops is no lost signal", async () => {
  setReadTimeout(60_000);
  const page = new AbortController();
  const asked = customFetch("https://x/api/trips", { signal: page.signal });
  page.abort();
  await assert.rejects(asked, (error) => (error as Error).name === "AbortError" && !isOfflineFailure(error));
  assert.equal(PhoneRequest.last.aborted, true);
});

test("an answer in time comes through, also the server's no", async () => {
  setReadTimeout(60_000);
  const trips = customFetch("https://x/api/trips");
  PhoneRequest.last.answer(200, { trips: [] });
  assert.deepEqual(await trips, { trips: [] });
  const route = customFetch("https://x/api/etrike/routes/9");
  PhoneRequest.last.answer(404, { error: "Route not found" });
  await assert.rejects(route, (error) => (error as { status?: number }).status === 404);
});

test("what is sent has the limit of its own page, and the website has none", async () => {
  setReadTimeout(5);
  void customFetch("https://x/api/trips", { method: "POST", body: "{}" });
  setReadTimeout(null);
  void customFetch("https://x/api/trips");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(fetched, [undefined, undefined]);
});

test("the app sets the limit before its first question", () => {
  const layout = readFileSync(new URL("../app/_layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /setBaseUrl\(API_BASE_URL\);[\s\S]*?setReadTimeout\(30_000\);[\s\S]*?new QueryClient\(/);
});
