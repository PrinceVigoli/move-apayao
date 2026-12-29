import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import {
  FixedLoopLiveHub,
  fixedLoopChannel,
  parseDriverLocation,
  publishFixedLoopChange,
  type SubscriberLike,
} from "./fixed-loop-live";

class FakeSub extends EventEmitter implements SubscriberLike {
  patterns: string[] = [];
  channels: string[] = [];
  async psubscribe(...p: string[]) { this.patterns.push(...p); return p.length; }
  async subscribe(...c: string[]) { this.channels.push(...c); return c.length; }
  async unsubscribe(...c: string[]) { this.channels = this.channels.filter((x) => !c.includes(x)); return 0; }
}

const listener = (serviceId: number, driverId: string | null = null) => {
  const changed: number[] = [];
  const locations: { lat: number; lon: number; ts: number }[] = [];
  return {
    changed, locations,
    l: { serviceId, driverId, onChanged: (runId: number) => changed.push(runId), onLocation: (loc: { lat: number; lon: number; ts: number }) => locations.push(loc) },
  };
};

test("channel name is per service", () => {
  assert.equal(fixedLoopChannel(3), "fixedloop:updates:3");
});

test("publish sends the run id on the service channel", async () => {
  const sent: [string, string][] = [];
  await publishFixedLoopChange(3, 9, { publish: async (c, m) => { sent.push([c, m]); return 1; } });
  assert.deepEqual(sent, [["fixedloop:updates:3", '{"runId":9}']]);
});

test("a failed publish never throws, so a saved booking is not turned into an error", async () => {
  await assert.doesNotReject(publishFixedLoopChange(3, 9, { publish: async () => { throw new Error("redis down"); } }));
});

test("driver location parsing rejects bad or foreign messages", () => {
  assert.equal(parseDriverLocation("not json", "d1"), null);
  assert.equal(parseDriverLocation(JSON.stringify({ driverId: "d1", lat: "18", lon: 121, ts: 1 }), "d1"), null);
  assert.equal(parseDriverLocation(JSON.stringify({ driverId: "d2", lat: 18, lon: 121, ts: 1 }), "d1"), null);
  assert.deepEqual(parseDriverLocation(JSON.stringify({ driverId: "d1", lat: 18.3, lon: 121.4, ts: 5 }), "d1"), { lat: 18.3, lon: 121.4, ts: 5 });
});

test("hub delivers change signals only to listeners of that service", async () => {
  const sub = new FakeSub();
  const hub = new FixedLoopLiveHub(sub);
  const a = listener(3);
  const b = listener(4);
  hub.addListener(a.l);
  hub.addListener(b.l);
  await hub.ready();
  assert.deepEqual(sub.patterns, ["fixedloop:updates:*"]);
  sub.emit("pmessage", "fixedloop:updates:*", "fixedloop:updates:3", '{"runId":12}');
  assert.deepEqual(a.changed, [12]);
  assert.deepEqual(b.changed, []);
});

test("hub subscribes to watched drivers and drops them when the last stream closes", async () => {
  const sub = new FakeSub();
  const hub = new FixedLoopLiveHub(sub);
  const a = listener(3, "d1");
  const b = listener(3, "d1");
  const offA = hub.addListener(a.l);
  const offB = hub.addListener(b.l);
  await hub.settled();
  assert.deepEqual(sub.channels, ["driver:location:d1"]);
  sub.emit("message", "driver:location:d1", JSON.stringify({ driverId: "d1", lat: 18, lon: 121, ts: 7 }));
  assert.deepEqual(a.locations, [{ lat: 18, lon: 121, ts: 7 }]);
  offA();
  await hub.settled();
  assert.deepEqual(sub.channels, ["driver:location:d1"], "still watched by the other stream");
  await hub.setListenerDriver(b.l, "d2");
  assert.deepEqual(sub.channels, ["driver:location:d2"]);
  offB();
  await hub.settled();
  assert.deepEqual(sub.channels, []);
});

test("removing a listener leaves nothing behind", () => {
  const hub = new FixedLoopLiveHub(new FakeSub());
  const off = hub.addListener(listener(3).l);
  assert.equal(hub.listenerCount(), 1);
  off();
  off();
  assert.equal(hub.listenerCount(), 0);
});

test("Redis forgets every channel when it goes away: the hub asks for all of them each time it is back", async () => {
  const sub = new FakeSub();
  const hub = new FixedLoopLiveHub(sub);
  hub.addListener(listener(3, "d1").l);
  await hub.settled();
  for (const time of ["first", "second"]) {
    sub.patterns = [];
    sub.channels = [];
    sub.emit("ready");
    await hub.settled();
    assert.deepEqual([sub.patterns, sub.channels], [["fixedloop:updates:*"], ["driver:location:d1"]], time);
  }
});

test("a channel could not be given back while Redis was away: the hub gives it back when Redis is there again", async () => {
  const sub = new FakeSub();
  const hub = new FixedLoopLiveHub(sub);
  const off = hub.addListener(listener(3, "d1").l);
  hub.addListener(listener(3, "d2").l);
  await hub.settled();
  const { unsubscribe } = sub;
  sub.unsubscribe = async () => { throw new Error("Connection is closed."); };
  off();
  await hub.settled();
  sub.unsubscribe = unsubscribe;
  // The client itself asks again for every channel it still has.
  sub.emit("ready");
  await hub.settled();
  assert.deepEqual([...new Set(sub.channels)], ["driver:location:d2"]);
});

test("a channel that Redis did not take is asked for again with the next change", async () => {
  const sub = new FakeSub();
  const hub = new FixedLoopLiveHub(sub);
  hub.addListener(listener(3, "d1").l);
  await hub.settled();
  const { subscribe } = sub;
  sub.channels = [];
  sub.subscribe = async () => { throw new Error("LOADING Redis is loading the dataset in memory"); };
  sub.emit("ready");
  await hub.settled();
  sub.subscribe = subscribe;
  hub.addListener(listener(3).l);
  await hub.settled();
  assert.deepEqual(sub.channels, ["driver:location:d1"]);
});

test("Redis is away again before it took the channels: the hub goes on and asks at the next start", async () => {
  const sub = new FakeSub();
  const hub = new FixedLoopLiveHub(sub);
  hub.addListener(listener(3, "d1").l);
  await hub.settled();
  const { psubscribe, subscribe } = sub;
  sub.psubscribe = sub.subscribe = async () => { throw new Error("Reached the max retries per request limit"); };
  sub.emit("ready");
  await hub.settled();
  Object.assign(sub, { psubscribe, subscribe, patterns: [], channels: [] });
  sub.emit("ready");
  await hub.settled();
  assert.deepEqual([sub.patterns, sub.channels], [["fixedloop:updates:*"], ["driver:location:d1"]]);
});
