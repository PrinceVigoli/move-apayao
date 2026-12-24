/** The shift in words: duty in the LGU build, online in the C-trike build (release 2, D17). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { goOnlineLocationError } from "./location-gate";
import { END_DUTY_BLOCKED, shiftWords } from "./shift-words";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("LGU build: duty, never online or offline", () => {
  const w = shiftWords("ejeep");
  assert.deepEqual([w.on, w.off, w.start, w.end], ["On duty", "Off duty", "Start duty", "End duty"]);
  assert.equal(END_DUTY_BLOCKED, "You can end duty after this trip.");
  for (const text of [...Object.values(w), END_DUTY_BLOCKED]) assert.doesNotMatch(text, /online|offline/i, text);
});

test("C-trike build: the words drivers know, unchanged", () => {
  assert.deepEqual(shiftWords("trike"), {
    on: "Online",
    off: "Offline",
    start: "Go online",
    end: "Go offline",
    startFailed: "Could not go online.",
    restoreFailed: "Could not restore your shift. Go online again.",
    locationNeeded: "Location permission is required to go online.",
    locationOff: "Turn on location to go online.",
  });
});

test("location off says so in the build's words", () => {
  const off = { permission: "granted", servicesEnabled: false };
  assert.equal(goOnlineLocationError(off, shiftWords("ejeep").locationOff), "Turn on location to start duty.");
  assert.equal(goOnlineLocationError(off, shiftWords("trike").locationOff), "Turn on location to go online.");
  assert.equal(goOnlineLocationError({ ...off, servicesEnabled: true }, "x"), null);
});

test("wiring: the shift's errors and the location notification use the build's words", () => {
  const ctx = read("../contexts/DriverStatusContext.tsx");
  assert.match(ctx, /const WORDS = shiftWords\(APP_VARIANT\);/);
  for (const word of ["locationNeeded", "locationOff", "startFailed", "restoreFailed"]) {
    assert.match(ctx, new RegExp(`WORDS\\.${word}`), word);
  }
  assert.doesNotMatch(ctx, /setError\([^\n]*"[^"\n]*online/i);
  assert.match(read("./location-task.ts"), /const shiftOn = shiftWords\(APP_VARIANT\)\.on;/);
});

test("wiring: leaving the account says duty in the LGU build", () => {
  const account = read("../app/account.tsx");
  assert.match(account, /APP_VARIANT === "trike" \? "You will be taken offline and signed out\." : "Your duty will end and you will be signed out\."/);
  assert.equal(account.split("taken offline").length - 1, 1);
});

test("wiring: no LGU screen calls duty online or offline", () => {
  for (const p of [
    "../components/EtrikeRoutePanel.tsx",
    "../components/FixedLoopOperatorPanel.tsx",
    "./etrike-route-view.ts",
    "./municipality.ts",
  ]) {
    // Text on a screen, not a comment, a name or a "go_online" value.
    const text = read(p).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    assert.doesNotMatch(text, /(You're|[Gg]o) (online|offline)/, p);
  }
});
