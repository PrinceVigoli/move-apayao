import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Writable } from "node:stream";
import test from "node:test";
import pino, { stdSerializers } from "pino";
import { DrizzleQueryError } from "drizzle-orm";
import { errorLogSerializer, redactErrorForLog, stripQueryParams } from "./log-redact";

const SECRET_LAT = "18.4123456";
const SECRET_TEXT = "meet me at my house";

function pgError() {
  return Object.assign(new Error("new row for relation \"trips\" violates check constraint \"trips_coordinates_check\""), {
    code: "23514",
    constraint: "trips_coordinates_check",
    table: "trips",
    detail: `Failing row contains (1, ${SECRET_LAT}, 121.1, ${SECRET_TEXT}).`,
  });
}

function queryError() {
  return new DrizzleQueryError(
    "update driver_profiles set current_lat = $1, current_lon = $2 where user_id = $3",
    [SECRET_LAT, "121.1", SECRET_TEXT],
    pgError(),
  );
}

function logLine(serializers: Record<string, (v: unknown) => unknown>, obj: Record<string, unknown>): string {
  let out = "";
  const stream = new Writable({ write(chunk, _enc, cb) { out += chunk.toString(); cb(); } });
  pino({ serializers }, stream).error(obj, "failed");
  return out;
}

test("stripQueryParams cuts the params and is idempotent", () => {
  const once = stripQueryParams(`Failed query: select $1\nparams: ${SECRET_LAT}`);
  assert.equal(once, "Failed query: select $1\nparams: [redacted]");
  assert.equal(stripQueryParams(once), once);
  assert.equal(stripQueryParams("plain message"), "plain message");
});

test("a DrizzleQueryError's params, message, stack and the pg detail are redacted", () => {
  const original = queryError();
  const json = JSON.stringify(errorLogSerializer(original));
  assert.ok(!json.includes(SECRET_LAT), json);
  assert.ok(!json.includes(SECRET_TEXT), json);
  // Debugging context stays: the SQL with placeholders, code, constraint, and the database's own message.
  assert.ok(json.includes("current_lat = $1"));
  assert.ok(json.includes("trips_coordinates_check"));
  assert.ok(json.includes("violates check constraint"));
  assert.ok(json.includes("DrizzleQueryError"));
  // The original error is not modified.
  assert.deepEqual(original.params, [SECRET_LAT, "121.1", SECRET_TEXT]);
  assert.ok(original.message.includes(SECRET_LAT));
});

test("the logger's err and error keys never carry query values", () => {
  for (const key of ["err", "error"]) {
    const line = logLine({ err: errorLogSerializer, error: errorLogSerializer }, { [key]: queryError(), driverId: "d1" });
    assert.ok(!line.includes(SECRET_LAT), `${key}: ${line}`);
    assert.ok(!line.includes(SECRET_TEXT), `${key}: ${line}`);
    assert.ok(line.includes("Failed query"), `${key}: ${line}`);
  }
});

test("the pino-http path (std serializer first, then ours) is redacted too", () => {
  // pino-http wraps a custom err serializer as custom(stdSerializers.err(err)).
  const wrapped = (err: unknown) => errorLogSerializer(stdSerializers.err(err as Error));
  for (const input of [queryError(), redactErrorForLog(queryError())]) {
    const json = JSON.stringify(wrapped(input));
    assert.ok(!json.includes(SECRET_LAT), json);
    assert.ok(!json.includes(SECRET_TEXT), json);
  }
  // Pre-redacted (as the app.ts handler does), the cause's message survives.
  const json = JSON.stringify(wrapped(redactErrorForLog(queryError())));
  assert.ok(json.includes("violates check constraint"), json);
});

test("errors without query values pass through unchanged", () => {
  const plain = new Error("boom");
  assert.equal(redactErrorForLog(plain), plain);
  assert.equal(redactErrorForLog("text"), "text");
  assert.equal(redactErrorForLog(null), null);
});

test("a circular cause chain does not loop", () => {
  const a = queryError() as Error & { cause?: unknown };
  a.cause = a;
  const json = JSON.stringify(errorLogSerializer(a));
  assert.ok(!json.includes(SECRET_LAT));
});

test("the app logger and the pino-http error serializer are both wired", () => {
  const logger = readFileSync(new URL("./logger.ts", import.meta.url), "utf8");
  assert.match(logger, /err: errorLogSerializer/);
  assert.match(logger, /error: errorLogSerializer/);
  const app = readFileSync(new URL("../app.ts", import.meta.url), "utf8");
  assert.match(app, /err: errorLogSerializer/);
  assert.match(app, /err: redactErrorForLog\(err\)/);
});
