/**
 * What the driver app sends while the phone is locked or another app is in
 * front (seen on a phone, 26 Dec 2026): React Native's fetch hands its answers
 * over with setTimeout, and Android stops timers there. An SOS then sent one
 * place and no more, and the vehicle left the map with its 15-minute token.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";
import {
  backgroundFetch,
  customFetch,
  recordFixedLoopHop,
  setBaseUrl,
  setReadTimeout,
  type CustomFetchOptions,
} from "@workspace/api-client-react";
import { positionIsLate } from "./location-mode";
import { isOfflineFailure } from "./offline-errors";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

/** React Native's XMLHttpRequest, as far as backgroundFetch uses it. */
class FakeRequest {
  static last: FakeRequest;
  method = "";
  url = "";
  headers: Record<string, string> = {};
  timeout = 0;
  sent: unknown = "not sent";
  aborted = false;
  status = 0;
  responseText = "";
  /** Null as in React Native, when no answer has come. */
  answerHeaders: string | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;
  constructor() {
    FakeRequest.last = this;
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    assert.ok(this.url, "a header before open() is an error in React Native");
    this.headers[name] = value;
  }
  send(body: unknown) {
    this.sent = body;
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  getAllResponseHeaders() {
    return this.answerHeaders;
  }
  answer(status: number, text: string, headers: string[] = []) {
    this.status = status;
    this.responseText = text;
    this.answerHeaders = headers.map((header) => `${header}\r\n`).join("");
    this.onload?.();
  }
}

/** Timers that nobody has cleared. Behind the lock screen none of them comes: only a test calls them. */
const timers = new Map<number, { fn: () => void; ms: number }>();
let timerId = 0;

const real = {
  XMLHttpRequest: globalThis.XMLHttpRequest,
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  fetch: globalThis.fetch,
};
beforeEach(() => {
  timers.clear();
  Object.assign(globalThis, {
    XMLHttpRequest: FakeRequest,
    setTimeout: (fn: () => void, ms: number) => {
      timers.set(++timerId, { fn, ms });
      return timerId;
    },
    clearTimeout: (id: number) => void timers.delete(id),
    fetch: () => assert.fail("the answer of fetch waits for a timer"),
  });
});
afterEach(() => {
  Object.assign(globalThis, real);
});

const put = (over: { timeoutMs?: number; signal?: AbortSignal } = {}) =>
  backgroundFetch("https://api/x", { method: "PUT", headers: { "X-App": "trike" }, body: "{}", ...over });

describe("backgroundFetch", () => {
  test("sends what it is given and hands the answer over without a timer", async () => {
    const asked = put({ timeoutMs: 20_000 });
    const { method, url, headers, sent, timeout } = FakeRequest.last;
    assert.deepEqual({ method, url, headers, sent }, {
      method: "PUT", url: "https://api/x", headers: { "X-App": "trike" }, sent: "{}",
    });
    // The phone itself ends a dead line, also behind the lock screen.
    assert.equal(timeout, 20_000);
    FakeRequest.last.answer(201, '{"id":7}');
    const answer = await asked;
    assert.deepEqual([answer.ok, answer.status, await answer.json()], [true, 201, { id: 7 }]);
    assert.equal(timers.size, 0, "a late timer stops nothing");
  });

  test("a request that still waits for its turn on the phone ends too, while the app is in front", async () => {
    // Five others are under way and get no answer: the phone's own limit has not even started.
    const asked = put({ timeoutMs: 20_000 });
    const [timer] = [...timers.values()];
    assert.equal(timer?.ms, 20_000);
    timer!.fn();
    assert.equal(FakeRequest.last.aborted, true);
    await assert.rejects(asked, (error) => isOfflineFailure(error));
    void put().catch(() => undefined);
    assert.deepEqual([FakeRequest.last.timeout, timers.size], [0, 0], "without a limit there is none");
  });

  test("an answer without a body, with its headers", async () => {
    const asked = put();
    FakeRequest.last.answer(204, "", ["retry-after: 7", "x-note: a: b"]);
    const { status, headers } = await asked;
    assert.deepEqual([status, headers.get("Retry-After"), headers.get("X-Note")], [204, "7", "a: b"]);
  });

  test("what is no answer of a server counts as no signal", async () => {
    const asked = put();
    FakeRequest.last.answer(0, "");
    await assert.rejects(asked, (error) => isOfflineFailure(error));
  });

  test("a refusal is an answer, not a failure", async () => {
    for (const status of [401, 409, 503]) {
      const asked = put();
      FakeRequest.last.answer(status, '{"code":"SOS_CLOSED"}');
      const answer = await asked;
      assert.deepEqual([answer.ok, answer.status, await answer.json()], [false, status, { code: "SOS_CLOSED" }]);
    }
  });

  test("an answer that is no JSON fails only where it is read", async () => {
    const asked = put();
    FakeRequest.last.answer(200, "<html>Sign in to Wi-Fi</html>");
    const answer = await asked;
    assert.equal(answer.ok, true);
    await assert.rejects(answer.json());
  });

  test("no line, a dead line and a stopped request count as no signal", async () => {
    for (const end of ["onerror", "ontimeout", "onabort"] as const) {
      const asked = put({ timeoutMs: 20_000 });
      FakeRequest.last[end]?.();
      await assert.rejects(asked, (error) => isOfflineFailure(error), end);
      assert.equal(timers.size, 0, end);
    }
  });

  test("a signal stops it, also one that came before", async () => {
    const stop = new AbortController();
    const asked = put({ signal: stop.signal });
    stop.abort();
    assert.equal(FakeRequest.last.aborted, true);
    // As with fetch: whoever stopped it has no bad line.
    await assert.rejects(asked, { name: "AbortError" });

    await assert.rejects(put({ signal: stop.signal }), { name: "AbortError" });
    assert.equal(FakeRequest.last.sent, "not sent");
  });

  test("a signal that comes after the answer changes nothing", async () => {
    const stop = new AbortController();
    const asked = put({ signal: stop.signal });
    FakeRequest.last.answer(200, "{}");
    stop.abort();
    assert.equal(FakeRequest.last.aborted, false);
    assert.equal((await asked).status, 200);
  });
});

describe("a tap of the e-jeep driver (backgroundTimeoutMs)", () => {
  /** As lib/run-taps.ts sends it. */
  const tap = () => {
    const options: CustomFetchOptions = { headers: { authorization: "Bearer me" }, backgroundTimeoutMs: 12_000 };
    return recordFixedLoopHop(7, { tapId: "t1", kind: "on" }, options);
  };
  const json = "content-type: application/json; charset=utf-8";
  beforeEach(() => setBaseUrl("https://api"));
  afterEach(() => setBaseUrl(null));

  test("goes out as always, and its answer waits for no timer", async () => {
    const asked = tap();
    const { method, url, headers, sent, timeout } = FakeRequest.last;
    assert.deepEqual([method, url, timeout], ["POST", "https://api/api/fixed-loop/runs/7/hops", 12_000]);
    assert.deepEqual([headers["authorization"], headers["content-type"]], ["Bearer me", "application/json"]);
    assert.deepEqual(JSON.parse(String(sent)), { tapId: "t1", kind: "on" });
    FakeRequest.last.answer(200, '{"tapId":"t1","kind":"on"}', [json]);
    assert.deepEqual(await asked, { tapId: "t1", kind: "on" });
  });

  test("what the list of taps reads of a refusal is there: status, code and when to ask again", async () => {
    const busy = tap();
    FakeRequest.last.answer(429, '{"error":"Slow down"}', [json, "retry-after: 7"]);
    await assert.rejects(busy, (error: { status?: number; data?: unknown; headers?: Headers }) => {
      assert.deepEqual([error.status, error.data, error.headers?.get("Retry-After")], [429, { error: "Slow down" }, "7"]);
      return true;
    });
    // A page of a Wi-Fi or a proxy is no answer of MOVE.
    const wifi = tap();
    FakeRequest.last.answer(502, "<html>Bad gateway</html>", ["content-type: text/html"]);
    await assert.rejects(wifi, (error: { status?: number; data?: unknown }) => {
      assert.deepEqual([error.status, typeof error.data], [502, "string"]);
      return true;
    });
    const lost = tap();
    FakeRequest.last.ontimeout?.();
    await assert.rejects(lost, (error) => isOfflineFailure(error) && !("status" in (error as object)));
  });
});

describe("a question of a page (setReadTimeout)", () => {
  beforeEach(() => {
    setBaseUrl("https://api");
    setReadTimeout(30_000);
  });
  afterEach(() => {
    setBaseUrl(null);
    setReadTimeout(null);
  });

  test("open at the moment of locking, it ends by the phone's own limit and gives its place back", async () => {
    const asked = customFetch("/api/trips?role=driver");
    const { method, url, sent, timeout } = FakeRequest.last;
    assert.deepEqual([method, url, sent, timeout], ["GET", "https://api/api/trips?role=driver", null, 30_000]);
    // None of the timers comes now; Android ends the request by itself.
    FakeRequest.last.ontimeout?.();
    await assert.rejects(asked, (error) => isOfflineFailure(error));
    assert.equal(timers.size, 0);
  });

  test("its answer is read as always", async () => {
    const asked = customFetch("/api/trips");
    FakeRequest.last.answer(200, '{"trips":[{"id":7,"place":"Biñan · ₱40"}]}', ["content-type: application/json; charset=utf-8"]);
    assert.deepEqual(await asked, { trips: [{ id: 7, place: "Biñan · ₱40" }] });
    const gone = customFetch("/api/trips/9");
    FakeRequest.last.answer(404, '{"error":"Trip not found"}', ["content-type: application/json"]);
    await assert.rejects(gone, (error: { status?: number; data?: unknown }) => {
      assert.deepEqual([error.status, error.data], [404, { error: "Trip not found" }]);
      return true;
    });
    assert.equal(timers.size, 0);
  });
});

describe("what is sent with a locked phone", () => {
  test("the position, the saved track, the SOS and the token never use fetch", () => {
    for (const file of ["./location-task.ts", "./location-queue.ts", "./sos-engine.ts", "./sos-outbox.ts"]) {
      assert.doesNotMatch(read(file), /[^A-Za-z.]fetch\(/, file);
      assert.match(read(file), /backgroundFetch/, file);
    }
    const session = read("./session.ts");
    const refresh = session.slice(session.indexOf("async function doRefresh"), session.indexOf("export async function getAccessToken"));
    assert.match(refresh, /await backgroundFetch\(`\$\{base\(\)\}\/api\/auth\/refresh`/);
    assert.doesNotMatch(refresh, /[^A-Za-z.]fetch\(/);
  });

  test("each of them has a limit, and none makes its own with a timer", () => {
    for (const [file, limit] of [
      ["./location-task.ts", "LIVE_PUT_TIMEOUT_MS"],
      ["./location-queue.ts", "UPLOAD_TIMEOUT_MS"],
      ["./sos-engine.ts", "REQUEST_TIMEOUT_MS"],
      ["./session.ts", "REFRESH_TIMEOUT_MS"],
    ] as const) {
      assert.match(read(file), new RegExp(`timeoutMs: ${limit},`), file);
      assert.match(read(file), new RegExp(`const ${limit} = \\d\\d_000;`), file);
    }
    assert.doesNotMatch(read("./sos-engine.ts"), /setTimeout|AbortController/);
  });

  /** The real text of the function (its file needs the phone's own modules). A point is just when it was taken. */
  function liveSender() {
    const text = /export async function sendLivePosition\([^)]*\)[^{]*(\{[\s\S]*?\n\})/.exec(
      read("./location-task.ts").replace(/\r\n/g, "\n"),
    )![1]!
      .replace("point.capturedAt", "new Date(point).toISOString()");
    const asked: { point: number; end: (ok: boolean) => void }[] = [];
    const send = new Function(
      "API_BASE_URL", "LIVE_PUT_TIMEOUT_MS", "appHeaders", "getAccessToken", "backgroundFetch", "console", "positionIsLate",
      `let livePutRunning = false; let leftOut = null; let newestLiveAtMs = null; let lastWasLate = false;
       async function sendLivePosition(point) ${text}
       return sendLivePosition;`,
    )(
      "https://api", 20_000, () => ({}), async () => "token",
      (_url: string, { body }: { body: string }) =>
        new Promise<void>((resolve, reject) =>
          asked.push({ point: JSON.parse(body), end: (ok) => (ok ? resolve() : reject(new TypeError("Network request failed"))) }),
        ),
      { warn: () => undefined },
      positionIsLate,
    ) as (point: number) => Promise<void>;
    return { asked, send, settle: () => new Promise((resolve) => setImmediate(resolve)) };
  }

  test("a position that waited on the phone never takes the vehicle back", async () => {
    const { asked, send, settle } = liveSender();
    const now = Date.now();
    void send(now - 5_000);
    await settle();
    await send(now - 400_000); // while the newest one is on its way
    asked[0]!.end(true);
    await settle();
    assert.equal(asked.length, 1);
    void send(now - 1_000);
    await settle();
    asked[1]!.end(true);
    await settle();
    await send(now - 300_000); // and after it
    void send(now);
    await settle();
    assert.deepEqual(asked.map((x) => x.point), [now - 5_000, now - 1_000, now]);
  });

  test("a phone with a wrong clock stays on the map, whichever clock a position brings", async () => {
    // The phone is five minutes ahead. A position of the network has the phone's time, one of the satellites the true one.
    const { asked, send, settle } = liveSender();
    const phone = Date.now();
    const real = phone - 300_000;
    const times = [phone, real + 5_000, real + 10_000, real + 15_000, phone + 20_000, real + 25_000, real + 30_000];
    for (const time of times) {
      void send(time);
      await settle();
      asked.at(-1)!.end(true);
      await settle();
    }
    assert.deepEqual(asked.map((x) => x.point), [phone, real + 10_000, real + 15_000, phone + 20_000, real + 30_000]);
  });

  test("one live position at a time, and the last one before a stop is not lost", async () => {
    const { asked, send, settle } = liveSender();
    const first = send(1);
    await settle();
    await send(2); // these two do not wait: the upload of the queue comes right after
    await send(3);
    assert.deepEqual(asked.map((x) => x.point), [1]);
    asked[0]!.end(true);
    await first;
    await settle();
    assert.deepEqual(asked.map((x) => x.point), [1, 3], "only the newest one that had to wait");

    await send(4);
    asked[1]!.end(false);
    await settle();
    asked[2]!.end(false);
    await settle();
    assert.deepEqual(asked.map((x) => x.point), [1, 3, 4], "no signal: one more try, then it is quiet");
    void send(5);
    await settle();
    assert.deepEqual(asked.map((x) => x.point), [1, 3, 4, 5]);
  });

  test("nothing takes all five places a phone has for one server", () => {
    // One live position at a time. The saved track, the SOS and the token are never left out for it.
    const task = read("./location-task.ts");
    const push = /export async function sendLivePosition\([\s\S]*?\n\}/.exec(task.replace(/\r\n/g, "\n"))?.[0] ?? "";
    assert.match(push, /if \(livePutRunning\) \{\s*leftOut = point;\s*return;\s*\}\s*livePutRunning = true;\s*try \{/);
    assert.doesNotMatch(push, /flushLocationQueue|drainSos/);
    assert.equal(task.match(/livePutRunning/g)?.length, 4);
    // One that comes late is left out before it can take the place of a newer one that waits.
    assert.match(push, /lastWasLate = positionIsLate\(\{[^}]*\}\);\s*if \(lastWasLate\) return;\s*newestLiveAtMs = takenAtMs;\s*if \(livePutRunning\)/);
    assert.match(task, /await sendLivePosition\(latest\);\s*(\/\/[^\n]*\s*)*await flushLocationQueue\(\);/);
    // The open app sends too: every fix without "Allow all the time", and the backstop of 45 s.
    const status = read("../contexts/DriverStatusContext.tsx");
    assert.equal(status.match(/sendLivePosition\(point\)/g)?.length, 2);
    // Only going online waits for its position, before the server hears "available": also after an app start.
    assert.equal(status.match(/updateLocation\.mutate/g)?.length, 2);
    assert.match(status, /await updateLocation\.mutateAsync\(\{ data: \{ lat: c\.lat, lon: c\.lon \} \}\);\s*await updateAvailability/);
    assert.match(status, /sendPosition: \(\) => updateLocation\.mutateAsync\(/);
    // What the pages ask has an end too.
    const layout = read("../app/_layout.tsx");
    assert.match(layout, /setBaseUrl\(API_BASE_URL\);[\s\S]*?setReadTimeout\(30_000\);[\s\S]*?new QueryClient\(/);
  });

  test("a lost answer to the token is asked again while the server still knows the old one", () => {
    const seconds = (text: string, name: string) =>
      Number(new RegExp(`\\b${name} = ([\\d_]+)_000;`).exec(text)?.[1]?.replace(/_/g, ""));
    const limit = seconds(read("./session.ts"), "REFRESH_TIMEOUT_MS");
    const grace = seconds(read("../../api-server/src/lib/tokens.ts"), "REFRESH_GRACE_MS");
    assert.ok(limit > 0 && limit * 2 < grace, `${limit} s of ${grace} s`);
  });
});
