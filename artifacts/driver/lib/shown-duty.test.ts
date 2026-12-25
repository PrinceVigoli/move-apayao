import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { ejeepBar, ejeepPill, ejeepTripState } from "./ejeep-home";
import { etrikeOnlineControl, etrikePill } from "./etrike-route-view";
import { earningsPill } from "./home-pill";
import { shiftWords } from "./shift-words";
import { dutyBusy, dutyWord, shownDuty } from "./shown-duty";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("a shift saved on this phone is on duty while the app still brings it back", () => {
  assert.equal(shownDuty({ online: true, savedShift: undefined, locationOff: false }), "on");
  assert.equal(shownDuty({ online: false, savedShift: true, locationOff: false }), "on");
  assert.equal(shownDuty({ online: false, savedShift: false, locationOff: false }), "off");
});

test("until the phone has read what it saved, duty is neither on nor off", () => {
  assert.equal(shownDuty({ online: false, savedShift: undefined, locationOff: false }), "checking");
});

test("with location off nothing is brought back: the driver is not on duty", () => {
  assert.equal(shownDuty({ online: false, savedShift: true, locationOff: true }), "off");
});

test("the word for duty, in the words of the build", () => {
  const lgu = shiftWords("ejeep");
  assert.deepEqual([dutyWord("on", lgu), dutyWord("off", lgu), dutyWord("checking", lgu)], ["On duty", "Off duty", "Checking…"]);
  assert.equal(dutyWord("on", shiftWords("trike")), "Online");
});

test("while the app brings the shift back on a weak signal, the driver can end it, but not start", () => {
  assert.equal(dutyBusy({ duty: "on", toggling: false, restoring: true }), false);
  assert.equal(dutyBusy({ duty: "off", toggling: false, restoring: true }), true);
  assert.equal(dutyBusy({ duty: "off", toggling: false, restoring: false }), false);
  // Going online is being sent.
  assert.equal(dutyBusy({ duty: "off", toggling: true, restoring: false }), true);
  assert.equal(dutyBusy({ duty: "on", toggling: true, restoring: false }), true);
});

test("e-jeep: while checking, no word and no button about being off duty", () => {
  const stops = [{ name: "A" }, { name: "B" }];
  const run = { id: 1, status: "scheduled", departureAt: "2026-12-25T08:00:00Z", direction: "outbound", stops, currentStopIndex: 0 } as any;
  for (const status of [null, "scheduled", "boarding", "on_route", "completed"] as const) {
    const state = ejeepTripState({ onDuty: false, status });
    const bar = ejeepBar({
      state,
      onDuty: false,
      checking: true,
      run: status && { ...run, status },
      load: null,
      nextRun: null,
      nowMs: Date.parse("2026-12-25T07:00:00Z"),
      serviceOn: true,
      pastStop: false,
    });
    assert.notEqual(bar.main?.action, "start_duty", String(status));
    assert.notEqual(bar.main?.action, "end_duty", String(status));
    assert.equal(bar.duty, null, String(status));
    const pill = ejeepPill({ state, onDuty: false, checking: true, noSignal: true, direction: null });
    assert.equal(pill.text, "No signal · Checking…");
    assert.doesNotMatch(pill.a11y, /Off duty/);
  }
  // People still get on and off, and the e-jeep still arrives.
  const onRoute = ejeepBar({ state: "on_route", onDuty: false, checking: true, run: { ...run, status: "on_route" }, load: null, nextRun: null, nowMs: 0, serviceOn: true, pastStop: false });
  assert.equal(onRoute.main?.action, "arrive");
  assert.ok(onRoute.hops);
});

test("e-trike: while checking, no word and no button about being off duty", () => {
  assert.equal(etrikeOnlineControl({ state: "assigned", isOnline: false, checking: true }), "none");
  const pill = etrikePill({ onDuty: false, checking: true, noSignal: false, route: "Route 1" });
  assert.equal(pill.text, "Checking… · Route 1");
  assert.doesNotMatch(pill.a11y, /Off duty/);
});

test("C-trike: while checking, the earnings do not say offline", () => {
  for (const state of [{ state: "loading" }, { state: "error" }, { state: "ready", pesos: 0, trips: 0 }] as const) {
    assert.doesNotMatch(earningsPill({ online: false, checking: true, ...state }).a11y, /Offline/);
  }
});

test("wiring: the context reads the saved shift at once, not after the profile", () => {
  const ctx = read("../contexts/DriverStatusContext.tsx");
  assert.match(ctx, /const duty = shownDuty\(\{ online: isOnline, savedShift, locationOff \}\);/);
  const reader = ctx.slice(ctx.indexOf("const [savedShift, setSavedShift]"), ctx.indexOf("const [location, setLocation]"));
  assert.match(reader, /AsyncStorage\.getItem\(SHIFT_ONLINE_KEY\)/);
  assert.match(reader, /\}, \[isAuthenticated\]\);/);
  assert.doesNotMatch(reader, /\b(gate|suspended|profile)\.|if \([^)]*decided/);
  // Everything that ends a shift ends the saved one on the screen too.
  const part = (from: string, to: string) => ctx.slice(ctx.indexOf(from), ctx.indexOf(to));
  assert.match(part("const goOffline = useCallback", "const serverOfflineRun"), /setSavedShift\(false\)/);
  assert.match(part("const applyServerOffline = useCallback", "// Restore an intentionally active shift"), /setSavedShift\(false\)/);
  assert.match(part("if (suspended) {\n", "// Signed out (not merely"), /setSavedShift\(false\)/);
  assert.match(ctx, /if \(outcome === "done"\) setSavedShift\(false\);/);
});

test("wiring: End duty before the shift is brought back is not undone by the restore", () => {
  const ctx = read("../contexts/DriverStatusContext.tsx");
  assert.match(ctx.slice(ctx.indexOf("const restoreWanted = ()"), ctx.indexOf("const workNow = ()")), /!endedByDriver\.current/);
  assert.match(ctx.slice(ctx.indexOf("const goOffline = useCallback"), ctx.indexOf("const serverOfflineRun")), /endedByDriver\.current = true;/);
});

test("wiring: a restore never locks a button that ends the duty", () => {
  for (const [file, uses] of [
    ["../app/(tabs)/index.tsx", 2],
    ["../components/EtrikeRoutePanel.tsx", 1],
    ["../components/FixedLoopOperatorPanel.tsx", 1],
    ["../components/NotAssignedView.tsx", 1],
  ] as const) {
    const src = read(file);
    assert.equal(src.match(/\bdutyBusy\(/g)?.length, uses, file);
    assert.doesNotMatch(src, /\|\| (?:driver\.)?restoring\b/, file);
  }
});

test("wiring: End duty during a restore holds, on the server and for the location sharing", () => {
  const ctx = read("../contexts/DriverStatusContext.tsx");
  const restore = ctx.slice(ctx.indexOf("runRestoreRef.current = async"), ctx.indexOf("// Wait for the profile to decide"));
  assert.match(restore, /await bringBackOnServer\(\{/);
  assert.match(restore, /wanted: restoreWanted,\n\s*ended: \(\) => endedByDriver\.current \|\| suspendedRef\.current,\n\s*takeBack: \(\) => markWentOffline\(startedIn\),/);
  assert.doesNotMatch(restore.replace(/sendAvailable: [^\n]*/, ""), /isAvailable: true/);
  // Sharing that started after End duty stops again.
  assert.match(
    restore.slice(restore.indexOf("await startBroadcasting(")),
    /if \(!restoreWanted\(\)\) \{[^}]*else if \(endedByDriver\.current\) stopBroadcasting\(\{ keepForActiveWork: true \}\);/,
  );
  // And the driver is not told that something went wrong.
  const failed = ctx.slice(ctx.indexOf("const reconcileRestoreFailure = async"), ctx.indexOf("const runRestoreRef"));
  assert.match(failed, /if \(endedByDriver\.current\) \{\n\s*stopBroadcasting\(\{ keepForActiveWork: true \}\);\n\s*return;/);
  assert.ok(failed.indexOf("if (endedByDriver.current)") < failed.indexOf("setError("));
});

test("wiring: a cancel that ends the shift on the server ends a running restore too", () => {
  const ctx = read("../contexts/DriverStatusContext.tsx");
  const ended = ctx.slice(ctx.indexOf("const applyServerOffline = useCallback"), ctx.indexOf("// Restore an intentionally active shift"));
  const at = (text: string) => {
    const i = ended.indexOf(text);
    assert.ok(i >= 0, text);
    return i;
  };
  // Before anything waits, so the restore sees it at its next step.
  assert.ok(at("endedByDriver.current = true;") < at("await "));
  // The restore's "available" may have reached the server after the cancel. A go-online after this wins.
  assert.ok(at("const startedIn = offlineGeneration();") < at("await "));
  assert.match(ended, /await markWentOffline\(startedIn\)\.catch\(\(\) => undefined\);/);
});

test("wiring: every screen that names the duty uses the shown duty", () => {
  const ejeep = read("../components/FixedLoopOperatorPanel.tsx");
  assert.match(ejeep, /const onDuty = driver\.duty === "on";/);
  assert.match(ejeep, /const checking = driver\.duty === "checking";/);
  assert.doesNotMatch(ejeep, /onDuty: driver\.isOnline/);
  assert.match(ejeep, /isOnline: driver\.duty !== "off"/);

  const etrike = read("../components/EtrikeRoutePanel.tsx");
  assert.match(etrike, /etrikeOnlineControl\(\{ state, isOnline: driver\.duty === "on", checking \}\)/);
  assert.doesNotMatch(etrike, /onDuty: driver\.isOnline/);
  assert.match(etrike, /isOnline: driver\.duty !== "off"/);
  assert.match(etrike, /control === "none" \? null : \(\s*<OnlineButton/);

  const home = read("../app/(tabs)/index.tsx");
  assert.match(home, /const on = duty === "on";/);
  assert.match(home, /title=\{on \? "Online" : "Go online"\}/);
  assert.match(home, /const onlineButton = duty === "checking" \? null : \(/);
  assert.match(home, /isOnline: duty !== "off"/);

  assert.match(read("../app/(tabs)/profile.tsx"), /\{dutyWord\(duty, WORDS\)\}/);
  assert.match(read("../components/NotAssignedView.tsx"), /onDuty: driver\.duty === "on"/);
});
