import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type { EventStreamHandlers } from "./event-stream";
import {
  connectionText,
  createTrackingLink,
  freshPosition,
  progressPercent,
  progressWords,
  rememberStatus,
  trackingRetryMs,
  trackPollMs,
  vehicleLook,
  type TicketAnswer,
  type TrackingSnapshot,
} from "./tracking-retry";

/** Lets the promises inside the link run; the timers are fakes. */
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function setup(ticket: (n: number) => Promise<TicketAnswer>) {
  const streams: { handlers: EventStreamHandlers; closed: boolean; ticket: string }[] = [];
  let asked = 0;
  let clock = 0;
  let last: TrackingSnapshot | null = null;
  const link = createTrackingLink({
    ticket: () => ticket(++asked),
    open: (value, handlers) => {
      const stream = { handlers, closed: false, ticket: value };
      streams.push(stream);
      return { close: () => void (stream.closed = true) };
    },
    now: () => clock,
    onChange: (snapshot) => void (last = snapshot),
  });
  return {
    link,
    streams,
    asked: () => asked,
    state: () => last!,
    pass: async (ms: number) => {
      clock += ms;
      mock.timers.tick(ms);
      await settle();
    },
    send: (event: string, data: unknown) => {
      streams.at(-1)!.handlers.onEvent({ event, data: JSON.stringify(data) } as never);
    },
  };
}
const good = async (): Promise<TicketAnswer> => ({ status: 200, ticket: "t", serverNowMs: 1_000_000 });
const fix = (over: object = {}) => ({ driverId: "d-1", vehicleId: null, lat: 18.2, lon: 121.3, ts: 990_000, ...over });

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

describe("connecting again", () => {
  it("waits 3, 6, 12, 15, 15 seconds", () => {
    assert.deepEqual([0, 1, 2, 3, 4, 50].map(trackingRetryMs), [3000, 6000, 12000, 15000, 15000, 15000]);
  });

  it("after a thrown fetch, again and again until it works", async () => {
    const t = setup(async (n) => {
      if (n < 4) throw new TypeError("Network request failed");
      return good();
    });
    t.link.start();
    await settle();
    assert.equal(t.asked(), 1);
    assert.equal(t.state().state, "reconnecting");
    await t.pass(2_999);
    assert.equal(t.asked(), 1);
    await t.pass(1);
    assert.equal(t.asked(), 2);
    await t.pass(6_000);
    assert.equal(t.asked(), 3);
    await t.pass(12_000);
    assert.equal(t.asked(), 4);
    t.streams[0]!.handlers.onOpen?.(200);
    assert.equal(t.state().state, "live");
    // Live again: the next loss starts at 3 s.
    t.streams[0]!.handlers.onEnd?.("error", 0);
    assert.equal(t.state().state, "reconnecting");
    await t.pass(3_000);
    assert.equal(t.streams.length, 2);
  });

  it("after a refused ticket, a server error, or a request that never answers", async () => {
    for (const answer of [401, 500, 503]) {
      const t = setup(async () => ({ status: answer }));
      t.link.start();
      await settle();
      await t.pass(3_000);
      assert.equal(t.asked(), 2, String(answer));
      t.link.stop();
    }
    const silent = setup(() => new Promise(() => undefined));
    silent.link.start();
    await silent.pass(20_000);
    await silent.pass(3_000);
    assert.equal(silent.asked(), 2);
  });

  it("after a stream that opens badly, closes, or goes silent", async () => {
    const t = setup(good);
    t.link.start();
    await settle();
    t.streams[0]!.handlers.onOpen?.(401);
    assert.equal(t.streams[0]!.closed, true);
    await t.pass(3_000);
    t.streams[1]!.handlers.onOpen?.(200);
    t.streams[1]!.handlers.onEnd?.("ended", 200);
    await t.pass(3_000);
    t.streams[2]!.handlers.onOpen?.(200);
    // The server sends a ping every 25 s.
    await t.pass(50_000);
    t.send("ping", {});
    await t.pass(50_000);
    assert.equal(t.state().state, "live");
    await t.pass(10_000);
    assert.equal(t.state().state, "reconnecting");
    assert.equal(t.streams[2]!.closed, true);
    await t.pass(3_000);
    assert.equal(t.streams.length, 4);
  });

  it("at once when the signal is back or the app comes to the front", async () => {
    let works = false;
    const t = setup(async () => {
      if (!works) throw new TypeError("Network request failed");
      return good();
    });
    t.link.start();
    await settle();
    await t.pass(3_000);
    await t.pass(6_000);
    assert.equal(t.asked(), 3);
    works = true;
    t.link.nudge();
    await settle();
    assert.equal(t.asked(), 4);
    assert.equal(t.streams.length, 1);
    t.streams[0]!.handlers.onOpen?.(200);
    await t.pass(15_000);
    assert.equal(t.asked(), 4);
  });

  it("also when a connection still looks open: it can be dead after a pause", async () => {
    const t = setup(good);
    t.link.start();
    await settle();
    t.streams[0]!.handlers.onOpen?.(200);
    t.send("location", fix());
    t.link.nudge();
    assert.equal(t.state().state, "reconnecting");
    assert.equal(t.streams[0]!.closed, true);
    // The c-trike stays on the map meanwhile.
    assert.equal(t.state().location?.lat, 18.2);
    await settle();
    assert.equal(t.streams.length, 2);
    t.streams[1]!.handlers.onOpen?.(200);
    // Something late from the old one changes nothing.
    t.streams[0]!.handlers.onEnd?.("error", 0);
    assert.equal(t.state().state, "live");
    await t.pass(15_000);
    assert.equal(t.streams.length, 2);
  });

  it("does not wait for a request from before the pause, and drops its late answer", async () => {
    const answers: ((value: TicketAnswer) => void)[] = [];
    const t = setup(() => new Promise((resolve) => void answers.push(resolve)));
    t.link.start();
    t.link.nudge();
    await settle();
    assert.equal(t.asked(), 2);
    answers[1]!({ status: 200, ticket: "new" });
    await settle();
    answers[0]!({ status: 200, ticket: "old" });
    await settle();
    assert.deepEqual(t.streams.map((stream) => stream.ticket), ["new"]);
    assert.equal(t.streams[0]!.closed, false);
    await t.pass(30_000);
    assert.equal(t.asked(), 2);
  });
});

describe("stopping", () => {
  const never = async (t: ReturnType<typeof setup>) => {
    const asked = t.asked();
    t.link.nudge();
    await t.pass(60_000);
    assert.equal(t.asked(), asked);
    assert.equal(t.state().state, "stopped");
  };

  it("not this passenger's trip any more: 403 and 404 are final", async () => {
    for (const status of [403, 404]) {
      const ticket = setup(async () => ({ status }));
      ticket.link.start();
      await settle();
      await never(ticket);
      const stream = setup(good);
      stream.link.start();
      await settle();
      stream.streams[0]!.handlers.onOpen?.(status);
      await never(stream);
    }
  });

  it("the end of the ride is final", async () => {
    for (const reason of ["completed", "cancelled"]) {
      const t = setup(good);
      t.link.start();
      await settle();
      t.streams[0]!.handlers.onOpen?.(200);
      t.send("location", fix());
      t.send("status", { status: "in_progress" });
      t.send("end", { reason });
      assert.equal(t.state().tripStatus, reason);
      assert.equal(t.streams[0]!.closed, true);
      // Something late from the closed connection.
      t.send("status", { status: "accepted" });
      t.streams[0]!.handlers.onEnd?.("ended", 200);
      assert.equal(t.state().tripStatus, reason);
      await never(t);
    }
  });

  it("another kind of end is only a lost connection", async () => {
    const t = setup(good);
    t.link.start();
    await settle();
    t.send("end", { reason: "server_restart" });
    await t.pass(3_000);
    assert.equal(t.streams.length, 2);
  });

  it("nothing runs after the screen closed", async () => {
    let answer: (value: TicketAnswer) => void = () => undefined;
    const t = setup(() => new Promise((resolve) => (answer = resolve)));
    t.link.start();
    t.link.stop();
    answer(await good());
    await settle();
    assert.equal(t.streams.length, 0);
    await t.pass(60_000);
    assert.equal(t.asked(), 1);
  });
});

describe("how old a position is", () => {
  it("by the server's clock, then on the phone's running clock", async () => {
    const t = setup(good);
    t.link.start();
    await settle();
    t.streams[0]!.handlers.onOpen?.(200);
    // The server's clock said 1 000 000 at 0; this fix is 10 s older.
    t.send("location", fix());
    assert.equal(t.state().lastFixAt, -10_000);
    await t.pass(5_000);
    t.send("location", fix({ ts: 1_005_000, lat: 18.3 }));
    assert.equal(t.state().lastFixAt, 5_000);
    assert.equal(t.state().location?.lat, 18.3);
    // An older one that comes late does not move the c-trike back.
    t.send("location", fix({ ts: 1_001_000, lat: 18.1 }));
    assert.equal(t.state().location?.lat, 18.3);
    // Never from the future.
    t.send("location", fix({ ts: 9_000_000 }));
    assert.equal(t.state().lastFixAt, 5_000);
  });

  it("without the server's clock: from when it came, and a last known one is old", async () => {
    const t = setup(async () => ({ status: 200, ticket: "t" }));
    t.link.start();
    await settle();
    t.send("location", fix({ stale: true }));
    assert.equal(vehicleLook(0 - t.state().lastFixAt!), "old");
    await t.pass(1_000);
    t.send("location", fix({ ts: 991_000 }));
    assert.equal(t.state().lastFixAt, 1_000);
  });

  it("after a pause in which the phone's clock stood still", async () => {
    let serverNowMs: number | null = 1_000_000;
    let works = true;
    const t = setup(async () => {
      if (!works) throw new TypeError("Network request failed");
      return { status: 200, ticket: "t", serverNowMs };
    });
    t.link.start();
    await settle();
    t.streams[0]!.handlers.onOpen?.(200);
    t.send("location", fix({ ts: 1_000_000 }));
    assert.equal(t.state().lastFixAt, 0);
    // Ten minutes went by, the running clock says none.
    serverNowMs = 1_600_000;
    t.link.nudge();
    await settle();
    assert.equal(vehicleLook(0 - t.state().lastFixAt!), "gone");

    // No signal after the pause, so nobody can say how old it is: not live.
    t.send("location", fix({ ts: 1_600_000 }));
    assert.equal(vehicleLook(0 - t.state().lastFixAt!), "live");
    works = false;
    t.link.nudge();
    await settle();
    assert.equal(vehicleLook(0 - t.state().lastFixAt!), "old");
    works = true;
    await t.pass(3_000);
    assert.equal(vehicleLook(3_000 - t.state().lastFixAt!), "live");
  });

  it("a position without numbers is ignored", async () => {
    const t = setup(good);
    t.link.start();
    await settle();
    t.send("location", fix({ lat: "18" }));
    t.streams[0]!.handlers.onEvent({ event: "location", data: "{" } as never);
    assert.equal(t.state().location, null);
  });

  it("grey after 60 s, gone after 5 min", () => {
    assert.equal(vehicleLook(null), "gone");
    assert.equal(vehicleLook(59_999), "live");
    assert.equal(vehicleLook(60_000), "old");
    assert.equal(vehicleLook(299_999), "old");
    assert.equal(vehicleLook(300_000), "gone");
  });

  it("only this driver's fresh position gives the minutes", () => {
    const snapshot: TrackingSnapshot = {
      location: { ...fix(), source: "smartphone_gps" },
      lastFixAt: 0,
      tripStatus: null,
      state: "live",
    };
    assert.equal(freshPosition(snapshot, "d-1", 1_000)?.lat, 18.2);
    assert.equal(freshPosition(snapshot, "d-1", 60_000), null);
    // The ride went to another driver.
    assert.equal(freshPosition(snapshot, "d-2", 1_000), null);
    assert.equal(freshPosition({ ...snapshot, location: null, lastFixAt: null }, "d-1", 1_000), null);
  });
});

describe("the words", () => {
  it("say what is known, and no more", () => {
    assert.equal(connectionText("live", 2_000), "Live position");
    assert.equal(connectionText("reconnecting", null), "Connecting…");
    assert.equal(connectionText("live", null), "Waiting for the c-trike's position…");
    assert.equal(connectionText("reconnecting", 20_000), "Reconnecting… last seen just now");
    assert.equal(connectionText("reconnecting", 130_000), "Reconnecting… last seen 2 min ago");
    assert.equal(connectionText("live", 130_000), "Last seen 2 min ago");
    const lost = "We can't see the c-trike right now. You can still call the driver.";
    assert.equal(connectionText("reconnecting", 300_000), lost);
    assert.equal(connectionText("live", 300_000), lost);
    assert.equal(connectionText("stopped", 2_000), lost);
  });

  it("progress", () => {
    assert.deepEqual(
      ["requested", "accepted", "arrived", "in_progress", "completed"].map(progressPercent),
      [0, 10, 45, 60, 100],
    );
  });

  it("the middle word under the line goes with the ride", () => {
    assert.deepEqual(progressWords("accepted"), ["Driver confirmed", "Driver arriving", "Drop-off"]);
    assert.deepEqual(progressWords("arrived"), ["Driver confirmed", "Driver is here", "Drop-off"]);
    for (const status of ["in_progress", "completing", "completed"]) {
      assert.deepEqual(progressWords(status), ["Driver confirmed", "On board", "Drop-off"], status);
    }
  });

  it("the green line of a finished ride ends where the grey line ends", () => {
    // 100% of the row, begun 18 in, ran 18 past its right end.
    const screen = readFileSync(new URL("../app/trip/[id]/track.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
    assert.match(screen, /progressLine: \{\s*position: "absolute",\s*top: 10,\s*left: 18,\s*right: 18,/);
    assert.match(screen, /progressDone: \{ position: "absolute", top: 10, left: 18, height: 2 \}/);
    assert.match(screen, /styles\.progressDone,\s*\{ backgroundColor: colors\.primary \},\s*progress === 100 \? \{ right: 18 \} : \{ width: `\$\{progress\}%` \},/);
  });
});

describe("the status, from the trip and from the stream", () => {
  it("the newest wins", () => {
    let m = rememberStatus(null, { tripId: 7, poll: { status: "accepted", at: 1 }, stream: null });
    assert.equal(m.status, "accepted");
    m = rememberStatus(m, { tripId: 7, poll: { status: "accepted", at: 1 }, stream: "arrived" });
    assert.equal(m.status, "arrived");
    m = rememberStatus(m, { tripId: 7, poll: { status: "in_progress", at: 2 }, stream: "arrived" });
    assert.equal(m.status, "in_progress");
  });

  it("the end is final, from either side", () => {
    for (const end of ["completed", "cancelled"]) {
      let m = rememberStatus(null, { tripId: 7, poll: { status: "accepted", at: 1 }, stream: end });
      assert.equal(m.status, end);
      m = rememberStatus(m, { tripId: 7, poll: { status: "accepted", at: 2 }, stream: end });
      assert.equal(m.status, end);
      let p = rememberStatus(null, { tripId: 7, poll: { status: end, at: 1 }, stream: null });
      p = rememberStatus(p, { tripId: 7, poll: { status: end, at: 1 }, stream: "accepted" });
      assert.equal(p.status, end);
      assert.equal(rememberStatus(p, { tripId: 8, poll: null, stream: null }).status, null);
    }
  });

  it("asks for the trip every 10 s, every 5 s without the stream, until the trip itself is over", () => {
    const trip = { status: "accepted", offerPending: false, fareConfirm: null } as const;
    assert.equal(trackPollMs(trip, true), 10_000);
    assert.equal(trackPollMs(trip, false), 5_000);
    assert.equal(trackPollMs({ ...trip, status: "requested" }, false), 3_000);
    assert.equal(trackPollMs({ ...trip, status: "cancelled" }, false), false);
    assert.equal(trackPollMs(undefined, false), 5_000);
  });
});

describe("the screen", () => {
  const read = (path: string) =>
    readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const screen = read("app/trip/[id]/track.tsx");

  it("messages open the chat; nothing is promised for later", () => {
    assert.match(screen, /router\.push\(`\/trip\/\$\{tripId\}\/chat`\)/);
    assert.doesNotMatch(screen, /future update|Plate pending|\bPIN\b/);
  });

  it("the driver comes from the view, never from the raw answer", () => {
    assert.match(screen, /tripScreenView\(withNewerStatus\(trip, status\), data\?\.driver, eta\)/);
    assert.equal(screen.match(/data\??\.driver/g)?.length, 1);
    assert.match(screen, /const driver = view\.stage === "cancelled" \? null : view\.driver;/);
  });

  it("an old position is drawn grey, a very old one not at all", () => {
    assert.match(screen, /driver=\{location && look !== "gone" \?/);
    assert.match(screen, /driverOld=\{look === "old"\}/);
    assert.match(read("components/RouteMap.tsx"), /old: driverOld,/);
    assert.match(read("components/map/AppMap.tsx"), /pin\.old \? ASSIGNED_PIN_OLD : ASSIGNED_PIN/);
  });

  it("Call and Message stand in the middle of their buttons, on one line or two", () => {
    // Without it the lines of a row that may wrap start at the top of the button.
    assert.match(screen, /peerAction: \{[^}]*flexWrap: "wrap",\s*alignContent: "center",/);
  });

  it("the driver's picture is their first letter, like on the ride page", () => {
    assert.match(screen, /styles\.avatar,[^>]*>\s*<AppText variant="headline" tone="primary">\s*\{driver\.name\.charAt\(0\)\.toUpperCase\(\)\}\s*<\/AppText>/);
    assert.doesNotMatch(screen, /name="user"/);
  });

  it("light clock icons on the green bar, only while it is in front", () => {
    assert.match(screen, /\{visible && <StatusBar style="light" \/>\}/);
  });

  it("the panel leaves room for the map and scrolls; Call, Message and Emergency stay in view under it", () => {
    assert.match(screen, /styles\.sheet,\s*\{ maxHeight: trackSheetMaxHeight\(pageHeight, headerHeight, barHeight\), /);
    // Counted from the page itself: older phones leave their own bars out of the window height.
    assert.match(screen, /<View\s+onLayout=\{\(e\) => setPageHeight\(e\.nativeEvent\.layout\.height\)\}\s+style=\{\[styles\.page, /);
    assert.match(screen, /  sheet: \{[^}]*overflow: "hidden",/);
    const [scrolls = "", bar = ""] = screen
      .slice(screen.indexOf("<ScrollView"), screen.indexOf("const styles"))
      .split("</ScrollView>");
    for (const part of [
      "{view.lines.map(",
      'title="Book again"',
      'title="Close"',
      "{styles.driverRow}",
      "{styles.progress}",
      "styles.routeCard,",
      'accessibilityLabel="View receipt"',
      "<TripShareControl",
      "{connectionText(",
    ]) {
      assert.ok(scrolls.includes(part), part);
    }
    assert.match(
      bar,
      /^\s*<View\s+onLayout=\{\(e\) => setBarHeight\(e\.nativeEvent\.layout\.height\)\}\s+style=\{\[styles\.actions, \{ paddingBottom: insets\.bottom \+ 18 \}\]\}/,
    );
    for (const label of ['"Call driver"', '"Message driver"', '"Emergency"']) assert.ok(bar.includes(label), label);
  });

  it("the way left is counted during the ride only, from a fresh position; the bar and the map go with it", () => {
    assert.match(
      screen,
      /const riding = view\.stage === "riding";\s*if \(riding\) \{\s*rideMemory\.current = rememberRide\(rideMemory\.current, \{\s*tripId,\s*polyline: trip\.routePolyline,\s*startKnown: tripStage\(trip\) === "riding",\s*startedAt: trip\.startedAt,\s*position: fresh,\s*\}\);\s*\}\s*const ride = riding \? rideMemory\.current : null;/,
    );
    assert.match(screen, /const progress = \(ride && rideBarPercent\(ride\)\) \?\? progressPercent\(status\);/);
    assert.match(screen, /drivenMetres=\{ride\?\.driven\}/);
    // It changes again and again: only the title is read out by itself.
    assert.match(
      screen,
      /\{subtitle && \(\s*<Text style=\{\[riding \? styles\.wayLeft : styles\.eta, \{ color: colors\.accent \}\]\}>\{subtitle\}<\/Text>\s*\)\}/,
    );
  });

  it("the driver's newest unread message stands above the three buttons and opens the chat", () => {
    assert.match(
      screen,
      /const message =\s*chat && driver && ongoing\s*\? driverMessageLine\(\{\s*\.\.\.chat,\s*driverId: trip\.driverId,\s*firstName: driver\.firstName,\s*riding,\s*startedAt: trip\.startedAt,\s*\}\)\s*: null;/,
    );
    const bar = screen.slice(screen.indexOf("</ScrollView>"), screen.indexOf("const styles"));
    // Read out when it comes; without one it takes no room. React Native leaves out a view that
    // has nothing but accessibilityLiveRegion, so this one has to be kept.
    const line = bar.match(/<View accessibilityLiveRegion="polite" collapsable=\{false\}>\s*\{message && \(([\s\S]*?)\n {12}\)\}\s*<\/View>\s*<View style=\{styles\.buttons\}>/)?.[1] ?? "";
    assert.match(line, /^\s*<TapOnce\s+onPress=\{\(\) => router\.push\(`\/trip\/\$\{tripId\}\/chat`\)\}/);
    assert.match(line, /accessibilityRole="button"\s+accessibilityLabel=\{message\}\s+accessibilityHint="Opens the chat"/);
    assert.match(line, /<Text\s+maxFontSizeMultiplier=\{1\.6\}\s+numberOfLines=\{2\}/);
    assert.match(screen, /\n {2}message: \{[^}]*minHeight: 48,/);
    assert.ok(bar.indexOf("{message && (") < bar.indexOf('"Call driver"'));
  });

  it("the share row stays after the ride ended, so sharing can be stopped", () => {
    assert.match(screen, /\n          <TripShareControl/);
  });

  it("wakes up with the signal and with the app", () => {
    const hook = read("hooks/useTripTracking.ts");
    assert.match(hook, /onlineManager\.subscribe\(\(online\) => \{\s*if \(online\) link\.nudge\(\);/);
    assert.match(hook, /if \(isForegroundAppState\(state\)\) link\.nudge\(\);/);
    assert.doesNotMatch(hook, /Date\.now\(/);
  });
});
