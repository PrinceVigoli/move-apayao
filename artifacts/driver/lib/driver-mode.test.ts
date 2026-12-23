import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { appForServiceClass, driverModeFor, homeTabTitle, lguHomeView, websiteDownloadUrl, workVariantFor } from "./driver-mode";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("appForServiceClass: e-jeep and e-trike use the LGU app, c-trike its own", () => {
  assert.equal(appForServiceClass("ejeep"), "ejeep-driver");
  assert.equal(appForServiceClass("etrike"), "ejeep-driver");
  assert.equal(appForServiceClass("ctrike"), "trike-driver");
  assert.equal(appForServiceClass(undefined), null);
  assert.equal(appForServiceClass("bus"), null);
});

test("driverModeFor: the LGU build follows the account, the C-trike build is c-trike only", () => {
  assert.equal(driverModeFor("ejeep", "ejeep"), "ejeep");
  assert.equal(driverModeFor("ejeep", "etrike"), "etrike");
  assert.equal(driverModeFor("ejeep", "ctrike"), "ejeep"); // the wrong-app gate blocks this account
  assert.equal(driverModeFor("ejeep", undefined), null);   // profile not fetched yet: never guess
  assert.equal(driverModeFor("ejeep", null), null);
  assert.equal(driverModeFor("trike", "ctrike"), "ctrike");
  assert.equal(driverModeFor("trike", "etrike"), "ctrike"); // the wrong-app gate blocks this account
  assert.equal(driverModeFor("trike", undefined), "ctrike");
});

test("workVariantFor and homeTabTitle", () => {
  assert.equal(workVariantFor("etrike", "ejeep"), "etrike");
  assert.equal(workVariantFor("ejeep", "ejeep"), "ejeep");
  assert.equal(workVariantFor("ctrike", "trike"), "trike");
  assert.equal(workVariantFor(null, "ejeep"), "ejeep");
  assert.equal(workVariantFor(null, "trike"), "trike");
  assert.equal(homeTabTitle("ejeep"), "Runs");
  assert.equal(homeTabTitle("etrike"), "Route");
  assert.equal(homeTabTitle("ctrike"), "Home");
  assert.equal(homeTabTitle(null), "Runs");
});

test("the wrong-app screen links to the website download section, not the Play Store", () => {
  assert.equal(websiteDownloadUrl("https://moveapayao.com"), "https://moveapayao.com/#download");
  assert.equal(websiteDownloadUrl("https://moveapayao.com/"), "https://moveapayao.com/#download");
  assert.doesNotMatch(read("./wrong-app.ts"), /play\.google\.com|playStoreUrl/);
  assert.match(read("./wrong-app.ts"), /appForServiceClass[^;]*from "\.\/driver-mode"/);
  const gate = read("../components/WrongAppGate.tsx");
  assert.match(gate, /websiteDownloadUrl\(LEGAL_BASE_URL\)/);
  assert.doesNotMatch(gate, /playStoreUrl|openOtherAppStore/);
});

test("lguHomeView: the LGU home picks a mode only from a loaded profile (never guess e-jeep)", () => {
  const base = { profileLoaded: false, serviceClass: undefined, profileFailed: false, profilePaused: false, savedEjeepService: false };
  // Loaded profile: the account's class decides.
  assert.equal(lguHomeView({ ...base, profileLoaded: true, serviceClass: "etrike" }), "etrike");
  assert.equal(lguHomeView({ ...base, profileLoaded: true, serviceClass: "ejeep" }), "ejeep");
  assert.equal(lguHomeView({ ...base, profileLoaded: true, serviceClass: "ctrike" }), "ejeep"); // the wrong-app gate blocks it
  // A loaded profile wins over a failed refetch and over saved runs.
  assert.equal(lguHomeView({ ...base, profileLoaded: true, serviceClass: "etrike", profileFailed: true, savedEjeepService: true }), "etrike");
  // Fetching the profile: neutral loading, never e-jeep.
  assert.equal(lguHomeView(base), "loading");
  // No signal at a cold start (query paused: pending, not loading, not error).
  // An e-trike account must not get the e-jeep "No service assigned" screen.
  assert.equal(lguHomeView({ ...base, profilePaused: true }), "waiting");
  // E-jeep offline cold start keeps its saved runs (the run list is saved to the device).
  assert.equal(lguHomeView({ ...base, profilePaused: true, savedEjeepService: true }), "ejeep");
  // Saved runs never skip a profile fetch that is under way.
  assert.equal(lguHomeView({ ...base, savedEjeepService: true }), "loading");
  // The profile failed with nothing loaded: the error view with Try again.
  assert.equal(lguHomeView({ ...base, profileFailed: true }), "error");
  assert.equal(lguHomeView({ ...base, profileFailed: true, savedEjeepService: true }), "error");
});

test("wiring: the LGU home decides from lguHomeView, with no e-jeep guess and SOS in the waiting view", () => {
  const home = read("../app/(tabs)/index.tsx");
  assert.doesNotMatch(home, /\?\? "ejeep"/);
  assert.doesNotMatch(home, /if \(profile\.isLoading\)\s*return/);
  assert.match(home, /const view = lguHomeView\(\{/);
  assert.match(home, /profileLoaded: !!profile\.data/);
  assert.match(home, /profilePaused: profile\.fetchStatus === "paused"/);
  assert.match(home, /savedEjeepService: !!savedRuns\.data\?\.service/);
  // The saved run list is only read from the device here, never fetched.
  assert.match(home, /const savedRuns = useListFixedLoopOperatorRuns\([^;]*enabled: false/);
  const waiting = home.slice(home.indexOf('view === "waiting"'));
  assert.match(waiting.slice(0, 900), /title="Waiting for signal…"[\s\S]*leading=\{<SosButton/);
  assert.match(home, /view === "etrike" \? <EtrikeRoutePanel \/> : <EjeepRunsContent \/>/);
});
