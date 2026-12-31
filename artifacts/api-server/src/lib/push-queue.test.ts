import assert from "node:assert/strict";
import test from "node:test";
import { pushQueue } from "./push-queue";

/** In which order messages leave, without Expo. */

/** Every message stays under way until `arrive`. */
function phones(atOnce: number) {
  const sent: string[] = [];
  const open = new Map<string, () => void>();
  const send = pushQueue((userId, { title }) => {
    const name = `${userId}: ${title}`;
    sent.push(name);
    return new Promise<void>((resolve) => open.set(name, resolve));
  }, atOnce);
  return {
    sent,
    send: (...messages: [userId: string, title: string][]) => send(messages.map(([userId, title]) => [userId, { title, body: "" }])),
    arrive: async (name: string) => { open.get(name)!(); await new Promise((resolve) => setImmediate(resolve)); },
  };
}

test("one person never has two messages under way: the second could be there first", async () => {
  const { sent, send, arrive } = phones(8);
  send(["ana", "cancelled"], ["ben", "cancelled"]);
  // Five seconds later the trip comes back, while the first message to Ana is tried again.
  send(["ana", "runs after all"], ["ben", "runs after all"], ["ana", "cancelled again"]);
  assert.deepEqual(sent, ["ana: cancelled", "ben: cancelled"]);
  await arrive("ben: cancelled");
  assert.deepEqual(sent.slice(2), ["ben: runs after all"]);
  await arrive("ana: cancelled");
  await arrive("ana: runs after all");
  assert.deepEqual(sent.slice(3), ["ana: runs after all", "ana: cancelled again"]);
});

test("only so many at once, and nobody waits for somebody else's slow phone", async () => {
  const { sent, send, arrive } = phones(2);
  send(["ana", "1"], ["ana", "2"], ["ben", "1"], ["cora", "1"], ["dan", "1"]);
  assert.deepEqual(sent, ["ana: 1", "ben: 1"]);
  await arrive("ben: 1");
  await arrive("cora: 1");
  await arrive("dan: 1");
  assert.deepEqual(sent, ["ana: 1", "ben: 1", "cora: 1", "dan: 1"]);
  await arrive("ana: 1");
  assert.equal(sent.at(-1), "ana: 2");
  await arrive("ana: 2");
  send(["ana", "3"]);
  assert.equal(sent.at(-1), "ana: 3");
});
