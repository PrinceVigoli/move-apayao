import assert from "node:assert/strict";
import test from "node:test";

process.env.REDIS_URL = "redis://127.0.0.1:1";

test("the subscriber of a stream asks for its channels each time Redis is back, for those that it needs then", async () => {
  const { openSubscriber } = await import("./redis");
  let channels: string[] = [];
  const asked: string[][] = [];
  const sub = openSubscriber(() => channels);
  sub.subscribe = (async (...names: string[]) => {
    asked.push(names);
    // It is gone again before it answers. Nobody waits for this call: it must not end the server.
    throw new Error("Reached the max retries per request limit");
  }) as never;

  sub.emit("ready");
  assert.deepEqual(asked, [], "nothing to listen to yet");
  channels = ["driver:location:d1"];
  sub.emit("ready");
  channels = ["driver:location:d2", "vehicle:location:v2"];
  sub.emit("ready");
  assert.deepEqual(asked, [["driver:location:d1"], ["driver:location:d2", "vehicle:location:v2"]]);
  await new Promise(setImmediate);
  sub.disconnect();
});
