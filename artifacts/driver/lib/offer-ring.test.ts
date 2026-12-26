/** The sound of a ride offer (release 2, D08). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import {
  OfferRing,
  RING_CHANNEL_ID,
  RING_NOTICE,
  RING_VIBRATION,
  foregroundBehaviour,
  offerPushOf,
  ringContent,
  ringId,
  ringSilence,
  type RingDevice,
  type ShownNotification,
} from "./offer-ring-core";
import { OfferAutoOpen, isRing, tripPushTap } from "./ride-offer";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const trip = (id: number) => ({ id, pickupLegKm: 1.4, pickupLegApproximate: false, distanceKm: 2, fareAmount: 67 });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

const NOW = Date.parse("2026-12-26T10:00:00Z");
const push = (tripId: number, id = `push-${tripId}`): ShownNotification => ({
  id,
  title: "New ride request",
  data: { type: "trip_offer", tripId },
  shownAtMs: NOW,
});
/** A push Android showed by itself while the app was closed: its data cannot be read back. */
const closedAppPush: ShownNotification = {
  id: "expo-notifications://foreign_notifications?tag=FCM-Notification%3A1&id=0",
  title: "New ride request",
  data: { "android.title": "New ride request" },
  shownAtMs: NOW,
};

/** A phone whose slow steps finish when the test says so. */
class FakePhone implements RingDevice {
  tray = new Map<string, ShownNotification>();
  log: string[] = [];
  gates: Partial<Record<"ensureChannel" | "shown" | "present", Promise<void>>> = {};
  /** Android shows the ring only after `present` has answered. */
  showLate = false;
  late: (() => void)[] = [];
  waits: (() => void)[] = [];
  constructor(...shown: ShownNotification[]) {
    for (const n of shown) this.tray.set(n.id, n);
  }
  async ensureChannel() {
    await this.gates.ensureChannel;
  }
  async shown() {
    await this.gates.shown;
    return [...this.tray.values()];
  }
  async present(id: string, content: { title: string; data: unknown }) {
    await this.gates.present;
    this.log.push(`ring ${id}`);
    const show = () => void this.tray.set(id, { id, title: content.title, data: content.data, shownAtMs: NOW });
    if (this.showLate) this.late.push(show);
    else show();
  }
  async dismiss(id: string) {
    this.log.push(`dismiss ${id}`);
    this.tray.delete(id);
  }
  wait() {
    return new Promise<void>((resolve) => this.waits.push(resolve));
  }
  async passTime() {
    for (let i = 0; i < 5; i++) {
      this.waits.splice(0).forEach((done) => done());
      await tick();
    }
  }
  get ringing() {
    return [...this.tray.values()].filter((n) => isRing(n.data)).map((n) => n.id);
  }
}
function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

test("an offer rings once, however often it is started", async () => {
  const phone = new FakePhone();
  const ring = new OfferRing(phone);
  await Promise.all([ring.start(trip(7)), ring.start(trip(7))]);
  await ring.start(trip(7));
  assert.deepEqual(phone.log, ["ring offer-ring-7"]);
  assert.equal(ring.wants(7), true);
  assert.equal(ring.wants(8), false);
});

test("stop takes the ring away at once, and the offer's push with it", async () => {
  const phone = new FakePhone();
  const ring = new OfferRing(phone);
  await ring.start(trip(7));
  phone.tray.set("push-7", push(7));
  phone.tray.set("chat", { id: "chat", title: "Passenger", data: { type: "trip_chat", tripId: 7 }, shownAtMs: NOW });
  void ring.stop(7);
  // Before anything is waited for: the tap itself silences it.
  assert.deepEqual(phone.ringing, []);
  await tick();
  assert.deepEqual([...phone.tray.keys()], ["chat"]);
});

for (const step of ["ensureChannel", "shown", "present"] as const) {
  test(`stop before the start is done (${step}) leaves silence`, async () => {
    const slow = gate();
    const phone = new FakePhone();
    phone.gates[step] = slow.promise;
    const ring = new OfferRing(phone);
    const started = ring.start(trip(7));
    await tick();
    const stopped = ring.stop(7);
    phone.gates = {};
    slow.open();
    await started;
    await phone.passTime();
    await stopped;
    assert.deepEqual(phone.ringing, []);
    if (step !== "present") assert.ok(!phone.log.includes("ring offer-ring-7"));
  });
}

test("a ring Android shows a moment after the stop is dismissed too", async () => {
  const phone = new FakePhone();
  phone.showLate = true;
  const ring = new OfferRing(phone);
  await ring.start(trip(7));
  const stopped = ring.stop(7);
  await tick();
  phone.late.forEach((show) => show());
  assert.deepEqual(phone.ringing, ["offer-ring-7"]);
  await phone.passTime();
  await stopped;
  assert.deepEqual(phone.ringing, []);
});

test("coming back to the offer rings again, and the earlier stop does not silence it", async () => {
  const phone = new FakePhone();
  const ring = new OfferRing(phone);
  await ring.start(trip(7));
  const stopped = ring.stop(7);
  await tick();
  await ring.start(trip(7));
  await phone.passTime();
  await stopped;
  assert.deepEqual(phone.ringing, ["offer-ring-7"]);
});

test("a push already ringing is dismissed before the app's own ring starts", async () => {
  for (const shown of [push(7), closedAppPush]) {
    const phone = new FakePhone(shown);
    await new OfferRing(phone).start(trip(7));
    assert.deepEqual(phone.log, [`dismiss ${shown.id}`, "ring offer-ring-7"]);
    assert.deepEqual([...phone.tray.keys()], ["offer-ring-7"]);
  }
});

test("a push that lands while the ring starts goes as well: one ring, never two", async () => {
  const slow = gate();
  const phone = new FakePhone();
  phone.gates.present = slow.promise;
  const started = new OfferRing(phone).start(trip(7));
  await tick();
  phone.tray.set(closedAppPush.id, closedAppPush);
  slow.open();
  await started;
  assert.deepEqual([...phone.tray.keys()], ["offer-ring-7"]);
});

test("a phone that cannot list or make notifications does not break the offer screen", async () => {
  const phone = new FakePhone();
  phone.shown = () => Promise.reject(new Error("no"));
  phone.ensureChannel = () => Promise.reject(new Error("no"));
  const ring = new OfferRing(phone);
  await ring.start(trip(7));
  assert.deepEqual(phone.ringing, ["offer-ring-7"]);
  phone.present = () => Promise.reject(new Error("no permission"));
  await ring.start(trip(8));
  phone.dismiss = () => Promise.reject(new Error("no"));
  const stopped = ring.stop(8);
  await phone.passTime();
  await stopped;
});

test("a new offer takes over from the one before", async () => {
  const phone = new FakePhone();
  const ring = new OfferRing(phone);
  await ring.start(trip(7));
  await ring.start(trip(8));
  await phone.passTime();
  assert.deepEqual(phone.ringing, ["offer-ring-8"]);
});

test("a ring left by an app that was closed goes at the next start, a live one stays", async () => {
  const old = { ...push(3, "offer-ring-3"), data: { type: "trip_offer_ring", tripId: 3 } };
  const phone = new FakePhone(old);
  const ring = new OfferRing(phone);
  await ring.start(trip(7));
  await ring.clearOld(NOW);
  assert.deepEqual([...phone.tray.keys()], ["offer-ring-7"]);
});

test("a request nobody answered in time leaves the phone's list, one of this moment stays", async () => {
  const ago = (seconds: number, n: ShownNotification) => ({ ...n, shownAtMs: NOW - seconds * 1000 });
  const service = { ...closedAppPush, id: `${closedAppPush.id}&service`, title: "You are online" };
  const chat = { ...push(7, "chat"), title: "Passenger", data: { type: "trip_chat", tripId: 7 } };
  const phone = new FakePhone(
    ago(36, push(4)),
    ago(3600, { ...closedAppPush, id: `${closedAppPush.id}&old` }),
    ago(35, push(5)),
    ago(12, closedAppPush),
    // The phone's clock was set back in between.
    ago(-3600, push(6)),
    ago(3600, chat),
    ago(3600, service),
  );
  await new OfferRing(phone).clearOld(NOW);
  assert.deepEqual([...phone.tray.keys()], ["push-5", closedAppPush.id, "push-6", "chat", service.id]);
});

test("with every position the list is looked at only now and then", async () => {
  const phone = new FakePhone();
  const ring = new OfferRing(phone);
  let looks = 0;
  phone.shown = async () => (looks++, []);
  for (let s = 0; s <= 60; s += 4) await ring.clearOldNowAndThen(NOW + s * 1000);
  assert.equal(looks, 2);
  await ring.clearOldNowAndThen(NOW - 3_600_000);
  assert.equal(looks, 3, "a clock that was set back does not stop it for an hour");
});

test("the LGU build never rings", async () => {
  const phone = new FakePhone();
  const ring = new OfferRing(phone, false);
  await ring.start(trip(7));
  await ring.stop(7);
  phone.tray.set("push-7", push(7));
  await ring.clearOld(NOW + 60_000);
  assert.deepEqual(phone.log, []);
  const data = { type: "trip_offer_ring", tripId: 7 };
  assert.deepEqual(foregroundBehaviour({ variant: "ejeep", data, chatOnScreen: false, ringWanted: true }), {
    banner: false,
    list: false,
    sound: false,
  });
});

test("which offer push belongs to a trip", () => {
  assert.equal(offerPushOf(push(7), 7), true);
  assert.equal(offerPushOf({ ...push(7), data: { type: "trip_offer", tripId: "7" } }, 7), true);
  assert.equal(offerPushOf(push(8), 7), false);
  // A driver has one offer at a time, so an unreadable one is this one.
  assert.equal(offerPushOf(closedAppPush, 7), true);
  assert.equal(offerPushOf({ ...closedAppPush, title: "Trip chat" }, 7), false);
  assert.equal(offerPushOf({ ...push(7, "offer-ring-7"), data: { type: "trip_offer_ring", tripId: 7 } }, 7), false);
});

test("in front: the ring sounds, the server's offer push stays quiet, chat and the rest are as before", () => {
  const at = (data: unknown, more: { chatOnScreen?: boolean; ringWanted?: boolean } = {}) => {
    const b = foregroundBehaviour({ variant: "trike", data, chatOnScreen: false, ringWanted: false, ...more });
    return [b.banner, b.list, b.sound];
  };
  const ringData = { type: "trip_offer_ring", tripId: 7 };
  assert.deepEqual(at(ringData, { ringWanted: true }), [true, true, true]);
  // Stopped before Android asked: not shown at all.
  assert.deepEqual(at(ringData), [false, false, false]);
  assert.deepEqual(at({ type: "trip_offer", tripId: 7 }), [false, true, false]);
  assert.deepEqual(at({ type: "trip_chat", tripId: 7 }), [true, true, true]);
  assert.deepEqual(at({ type: "trip_chat", tripId: 7 }, { chatOnScreen: true }), [false, false, false]);
  assert.deepEqual(at(null), [true, true, true]);
  const lgu = foregroundBehaviour({ variant: "ejeep", data: { type: "trip_offer" }, chatOnScreen: false, ringWanted: false });
  assert.deepEqual(lgu, { banner: true, list: true, sound: true });
});

test("the ring says what the offer says, without what is not known", () => {
  assert.deepEqual(ringContent(trip(7)), {
    title: "New ride request",
    body: "To pickup 1.4 km · Trip 2.0 km · ₱67",
    data: { type: "trip_offer_ring", tripId: 7 },
  });
  assert.equal(ringContent({ id: 7, distanceKm: 2, fareAmount: 56 }).body, "Trip 2.0 km · ₱56");
  assert.equal(ringId(7), "offer-ring-7");
});

test("tapping the ring does nothing when the offer is on screen, else opens it once", () => {
  const data = { type: "trip_offer_ring", tripId: 11 };
  const auto = new OfferAutoOpen();
  assert.equal(tripPushTap({ variant: "trike", data, tripId: 11, showing: true, autoOpen: auto }), "none");
  assert.equal(tripPushTap({ variant: "trike", data, tripId: 11, showing: false, autoOpen: auto }), "push");
  assert.equal(auto.take({ online: true, offerId: 11, showing: false }), false);
});


test("what keeps this phone from ringing", () => {
  const channel = { importance: 7, sound: "custom", bypassDnd: false };
  const sound = { on: true, volume: 1, filter: 1 };
  const why = (more: Partial<Parameters<typeof ringSilence>[0]> = {}) =>
    ringSilence({ allowed: true, channel, sound, ...more });
  assert.equal(why(), null);
  assert.equal(why({ channel: null }), null);
  assert.equal(why({ allowed: false }), "notifications_off");
  // Only the ride requests were turned down in the phone's settings.
  assert.equal(why({ channel: { ...channel, sound: null } }), "requests_muted");
  assert.equal(why({ channel: { ...channel, importance: 4 } }), "requests_muted");
  assert.equal(why({ channel: { ...channel, importance: 5 } }), null);
  // On silent or on vibrate.
  assert.equal(why({ sound: { ...sound, on: false } }), "too_quiet");
  assert.equal(why({ sound: { ...sound, volume: 0 } }), "too_quiet");
  assert.equal(why({ sound: { ...sound, volume: 3 / 15 } }), "too_quiet");
  assert.equal(why({ sound: { ...sound, volume: 4 / 15 } }), null);
  for (const filter of [2, 3, 4]) assert.equal(why({ sound: { ...sound, filter } }), "do_not_disturb");
  // Ride requests are one of the driver's exceptions; the stricter ones have none. Android says "silent" meanwhile.
  const exception = { ...channel, bypassDnd: true };
  assert.equal(why({ channel: exception, sound: { ...sound, on: false, filter: 2 } }), null);
  assert.equal(why({ channel: exception, sound: { on: false, volume: 0, filter: 2 } }), "too_quiet");
  assert.equal(why({ channel: exception, sound: { ...sound, on: false, filter: 3 } }), "do_not_disturb");
  // A phone that does not tell gets no notice.
  assert.equal(why({ sound: { ...sound, filter: 0 } }), null);
  assert.equal(why({ sound: null }), null);
});

test("wiring: the app and its native reader use the same names", () => {
  const module = "../modules/phone-sound/";
  const [className] = JSON.parse(read(`${module}expo-module.config.json`)).android.modules as string[];
  const kotlin = read(`${module}android/src/main/java/${className.replaceAll(".", "/")}.kt`);
  assert.match(kotlin, /Name\("PhoneSound"\)/);
  assert.match(read("./offer-ring.ts"), /requireOptionalNativeModule<.*>\("PhoneSound"\)/);
  for (const name of ["read", "turnOn"]) assert.match(kotlin, new RegExp(`Function\\("${name}"\\)`));
  for (const value of ["on", "volume", "filter"]) assert.match(kotlin, new RegExp(`"${value}" to `));
  // Since Android 16 the ring volume no longer counts for a notification.
  assert.match(kotlin, /SDK_INT >= 36\) AudioManager\.STREAM_NOTIFICATION else AudioManager\.STREAM_RING/);
});

test("wiring: old requests go when the app comes back, and behind the lock screen with the positions", () => {
  const hook = read("../hooks/usePushNotifications.ts");
  assert.match(hook, /if \(state === "active"\) void clearOldRings\(\);/);
  assert.match(hook, /back\.remove\(\);/);
  const task = read("./location-task.ts");
  const body = task.slice(task.indexOf("TaskManager.defineTask("));
  // Before anything that can wait for the network.
  assert.ok(body.indexOf("void clearOldRingsNowAndThen();") > 0);
  assert.ok(body.indexOf("void clearOldRingsNowAndThen();") < body.indexOf("await "));
});

test("the channel id is the server's, and the phone buzzes for the whole offer", () => {
  assert.equal(RING_CHANNEL_ID, "ride-offers-v1");
  assert.equal(RING_VIBRATION[0], 0);
  assert.equal(RING_VIBRATION.length % 2, 1);
  assert.equal(RING_VIBRATION.reduce((sum, ms) => sum + ms, 0), 30_000);
});

test("the sound file: 30 s, 16 kHz, mono, and exactly what the script makes", async () => {
  const wav = readFileSync(new URL("../assets/sounds/offer_ring.wav", import.meta.url));
  assert.equal(wav.toString("latin1", 0, 4), "RIFF");
  assert.equal(wav.readUInt16LE(20), 1); // plain PCM
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 16_000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), 30 * 16_000 * 2);
  assert.equal(wav.length, 44 + 30 * 16_000 * 2);
  let peak = 0;
  for (let i = 44; i < wav.length; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)));
  assert.ok(peak > 28_000 && peak < 32_767, `peak ${peak}`);
  const script = await import(new URL("../scripts/make-offer-ring.mjs", import.meta.url).href);
  assert.ok(wav.equals(script.makeOfferRing()));
});

test("wiring: the trike build carries the sound, the LGU build does not", () => {
  const require = createRequire(import.meta.url);
  const before = process.env.APP_VARIANT;
  try {
    for (const variant of ["trike", "ejeep"]) {
      process.env.APP_VARIANT = variant;
      delete require.cache[require.resolve("../app.config.js")];
      const plugins: unknown[] = require("../app.config.js")().plugins;
      const plugin = plugins.find((p) => (Array.isArray(p) ? p[0] : p) === "expo-notifications");
      assert.deepEqual(
        plugin,
        variant === "trike"
          ? ["expo-notifications", { sounds: ["./assets/sounds/offer_ring.wav"] }]
          : "expo-notifications",
      );
    }
  } finally {
    if (before === undefined) delete process.env.APP_VARIANT;
    else process.env.APP_VARIANT = before;
  }
});

test("wiring: the ring follows the buzzing, and both stop at the tap and when the offer ends", () => {
  const screen = read("../app/trip/[id].tsx");
  const effect = screen.slice(screen.indexOf("const buzzing ="), screen.indexOf("const chatQuery ="));
  assert.match(effect, /void startOfferRing\(trip\);/);
  assert.match(effect, /return \(\) => void stopOfferRing\(tripId\);/);
  for (const [from, to] of [
    ["const closeEndedOffer =", "router.dismissTo("],
    ["const onAccept =", "sendAccept()"],
    ["const onDecline =", "declineTrip.mutate("],
  ]) {
    const start = screen.indexOf(from);
    const part = screen.slice(start, screen.indexOf(to, start));
    assert.match(part, /Vibration\.cancel\(\);\s*void stopOfferRing\(tripId\);/, from);
  }
});

test("wiring: the push hook makes the channel for the trike build and uses the table above", () => {
  const hook = read("../hooks/usePushNotifications.ts");
  assert.match(hook, /foregroundBehaviour\(\{/);
  assert.match(hook, /ringWanted: ringWanted\(data\)/);
  assert.match(hook, /shouldShowBanner: show\.banner/);
  assert.match(hook, /shouldShowList: show\.list/);
  assert.match(hook, /shouldPlaySound: show\.sound/);
  // A phone that refuses the channel still gets its offers.
  assert.match(hook, /await ensureRingChannel\(\)\.catch\(/);
  // Before the permission question: the channel must exist when a push comes.
  assert.ok(hook.indexOf("await ensureRingChannel()") > 0);
  assert.ok(hook.indexOf("await ensureRingChannel()") < hook.indexOf("requestPermissionsAsync()"));
  const native = read("./offer-ring.ts");
  assert.match(native, /new OfferRing\(phone, receivesRideOffers\(APP_VARIANT\)/);
  assert.match(native, /AndroidAudioUsage\.NOTIFICATION_RINGTONE/);
  assert.match(native, /AndroidImportance\.MAX/);
});

test("wiring: in the phone's settings the other notifications are not called ride offers", () => {
  const hook = read("../hooks/usePushNotifications.ts");
  const channel = hook.match(/setNotificationChannelAsync\("rides", \{[\s\S]*?\}\);/)?.[0] ?? "";
  // The LGU app gets no chat, and neither app gets its ride requests here.
  assert.match(channel, /name: APP_VARIANT === "trike" \? "Messages and updates" : "Updates",/);
  assert.match(read("./offer-ring.ts"), /name: "Ride requests",/);
  // Only the name: they ring and buzz as before.
  assert.match(channel, /importance: Notifications\.AndroidImportance\.MAX,\s*sound: "default",\s*vibrationPattern: \[0, 250, 150, 250\],/);
});

test("wiring: Home says so while online when no ring can be heard", () => {
  const home = read("../app/(tabs)/index.tsx");
  assert.match(home, /const ring = useRingSilence\(\);/);
  assert.match(home, /\{isOnline && <RingOffNotice ring=\{ring\} \/>\}/);
  assert.match(home, /notice === "ring_off" && <RingOffNotice ring=\{ring\} /);
  assert.deepEqual(
    Object.values(RING_NOTICE).map((n) => [n.text, n.button]),
    [
      ["Turn on notifications to hear ride requests", "Open settings"],
      ["The sound of “Ride requests” is off on this phone", "Open settings"],
      ["“Do not disturb” is on. Ride requests make no sound.", "Open settings"],
      ["Your phone is too quiet for ride requests", "Turn on sound"],
    ],
  );
  const notice = read("../components/RingOffNotice.tsx");
  // Without notifications no request comes at all: that notice stays.
  assert.match(notice, /onDismiss=\{ring\.why === "notifications_off" \? undefined : ring\.close\}/);
  const hook = read("../hooks/useRingSilence.ts");
  // The phone's volume bar and quick settings tell the app nothing: it looks again by itself.
  assert.match(hook, /if \(!visible\) return;\s*check\(\);\s*const timer = setInterval\(check, 3_000\);/);
  assert.match(hook, /CHANNEL_NOTIFICATION_SETTINGS/);
  assert.match(hook, /turnOnSound\(\);\s*if \(\(await look\(\)\) !== why\) return;/);
  assert.match(hook, /await Linking\.openSettings\(\);/);
});
