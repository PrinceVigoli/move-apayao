/** No route or e-jeep yet: who to ask, and a check that answers (release 2, D18). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkAnswer, checkNow, notAssignedView } from "./not-assigned";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("says what is missing and who gives it", () => {
  const ejeep = notAssignedView({ mode: "ejeep", supportPhone: null, onDuty: false });
  const etrike = notAssignedView({ mode: "etrike", supportPhone: null, onDuty: false });
  assert.equal(ejeep.title, "No e-jeep yet");
  assert.equal(etrike.title, "No route yet");
  assert.equal(ejeep.body, "Ask the MOVE office to assign you.");
  assert.equal(etrike.body, ejeep.body);
});

test("a phone number: call the office; none: email", () => {
  const phone = notAssignedView({ mode: "ejeep", supportPhone: "09171234567", onDuty: false });
  assert.equal(phone.contact.title, "Call the office");
  assert.equal(phone.contact.url, "tel:09171234567");
  assert.match(phone.contact.failed, /09171234567/, "the number can still be read");
  const mail = notAssignedView({ mode: "ejeep", supportPhone: null, onDuty: false });
  assert.equal(mail.contact.title, "Email the office");
  assert.equal(mail.contact.url, null);
});

test("on duty: End duty, for the e-jeep too", () => {
  for (const mode of ["ejeep", "etrike"] as const) {
    assert.equal(notAssignedView({ mode, supportPhone: null, onDuty: true }).endDuty, true, mode);
    assert.equal(notAssignedView({ mode, supportPhone: null, onDuty: false }).endDuty, false, mode);
  }
});

test("Check again always answers", () => {
  const ok = { data: { service: null }, isError: false, error: null, fetchStatus: "idle" as const };
  assert.equal(checkAnswer(ok, false), "Checked just now. Still not assigned.");
  assert.equal(checkAnswer({ ...ok, fetchStatus: "paused" }, false), "No signal. Try again when it's back.");
  assert.equal(checkAnswer(ok, true), "No signal. Try again when it's back.");
  assert.equal(
    checkAnswer({ ...ok, isError: true, error: new TypeError("Network request failed") }, false),
    "No signal. Try again when it's back.",
  );
  // The server answered, but not with an assignment: not "checked".
  const busy = Object.assign(new Error("x"), { status: 500 });
  assert.equal(checkAnswer({ ...ok, isError: true, error: busy }, false), "Could not check. Try again.");
});

test("Check again answers also when the server never does", async () => {
  const none = { data: { service: null }, isError: false, error: null, fetchStatus: "idle" as const };
  assert.equal(await checkNow(async () => none), "Checked just now. Still not assigned.");
  // A weak signal: the phone waits without end.
  assert.equal(await checkNow(() => new Promise(() => {}), 5), "No signal. Try again when it's back.");
  assert.equal(await checkNow(() => Promise.reject(new Error("x"))), "Could not check. Try again.");
});

test("wiring: one view for both modes, with SOS on top", () => {
  const view = read("../components/NotAssignedView.tsx");
  // StateView draws `leading` above everything else.
  assert.match(view, /leading=\{<SosButton/);
  assert.match(view, /title="Check again"/);
  assert.match(view, /loading=\{checking && !offline\}/, "no spinner that waits for signal");
  assert.match(view, /if \(inFlight\.current\) return;/, "two quick taps check once");
  assert.match(view, /setAnswer\(await checkNow\(onCheck\)\);/, "the spinner always stops");
  assert.match(view, /title=\{WORDS\.end\}/);
  assert.match(view, /supportPhone: officePhone,/);
  assert.match(view, /openSupportEmail\(\)/);
  assert.match(read("../app/(tabs)/index.tsx"), /<NotAssignedView\s+mode="ejeep"/);
  assert.match(read("../components/EtrikeRoutePanel.tsx"), /<NotAssignedView\s+mode="etrike"/);
  for (const p of ["../app/(tabs)/index.tsx", "../components/EtrikeRoutePanel.tsx", "./etrike-route-view.ts"]) {
    assert.doesNotMatch(read(p), /administrator has not assigned/i, p);
  }
});

test("the sheet that saved a map inside Google Maps is gone, with its Profile row", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  assert.equal(existsSync(join(root, "components/OfflineMapSetupSheet.tsx")), false);
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(join(root, dir))) {
      const p = `${dir}/${name}`;
      if (statSync(join(root, p)).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(name) && !/\.test\.ts$/.test(name)) {
        if (/OfflineMap|"Offline map"/.test(readFileSync(join(root, p), "utf8"))) found.push(p);
      }
    }
  };
  for (const d of ["app", "components", "contexts", "hooks", "lib"]) walk(d);
  assert.deepEqual(found, []);
});

test("Profile: the LGU build shows no c-trike rating or trips, and says duty", () => {
  const profile = read("../app/(tabs)/profile.tsx");
  assert.match(profile, /\{APP_VARIANT === "trike" && \(\s*<StatRow/);
  assert.equal(profile.split("<StatRow").length - 1, 1);
  assert.match(profile, /\{isOnline \? WORDS\.on : WORDS\.off\}/);
});
