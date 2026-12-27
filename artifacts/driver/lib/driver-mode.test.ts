import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  appForServiceClass,
  driverModeFor,
  ejeepHomeState,
  homeTabTitle,
  lguHomeView,
  startDuty,
  websiteDownloadUrl,
  workVariantFor,
} from "./driver-mode";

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
  assert.equal(homeTabTitle("ejeep"), "Trips");
  assert.equal(homeTabTitle("etrike"), "Route");
  assert.equal(homeTabTitle("ctrike"), "Home");
  assert.equal(homeTabTitle(null), "Trips");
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
  const base = { profileLoaded: false, serviceClass: undefined, profileFailed: false, profilePaused: false, profileFailedByNetwork: false, savedEjeepService: false, savedEtrikeRoute: false };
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

test("lguHomeView: no signal shows what is saved on the phone, the e-trike route first", () => {
  const base = { profileLoaded: false, serviceClass: undefined, profileFailed: false, profilePaused: false, profileFailedByNetwork: false, savedEjeepService: false, savedEtrikeRoute: false };
  for (const noSignal of [{ profilePaused: true }, { profileFailed: true, profileFailedByNetwork: true }]) {
    assert.equal(lguHomeView({ ...base, ...noSignal, savedEtrikeRoute: true }), "etrike");
    assert.equal(lguHomeView({ ...base, ...noSignal, savedEjeepService: true }), "ejeep");
    // A loaded e-jeep profile deletes the saved route, so if it is there it is current.
    assert.equal(lguHomeView({ ...base, ...noSignal, savedEtrikeRoute: true, savedEjeepService: true }), "etrike");
    assert.equal(lguHomeView({ ...base, ...noSignal }), "waiting");
    // Still reading the phone: not "no signal" yet, and not the e-jeep of an e-trike driver.
    assert.equal(lguHomeView({ ...base, ...noSignal, savedEtrikeRoute: undefined, savedEjeepService: true }), "loading");
  }
  // The server refused the profile: an error, whatever is saved.
  assert.equal(lguHomeView({ ...base, profileFailed: true, savedEtrikeRoute: true }), "error");
  // A loaded profile always wins.
  assert.equal(lguHomeView({ ...base, profileLoaded: true, serviceClass: "ejeep", savedEtrikeRoute: true }), "ejeep");
  assert.equal(lguHomeView({ ...base, savedEtrikeRoute: true }), "loading");
});

test("startDuty: waits for this session's profile, and says why", () => {
  assert.deepEqual(startDuty({ profileLoaded: true, profileView: "saved" }), { disabled: false, note: null });
  assert.deepEqual(startDuty({ profileLoaded: false, profileView: "loading" }), { disabled: true, note: null });
  assert.deepEqual(startDuty({ profileLoaded: false, profileView: "no_signal" }), {
    disabled: true,
    note: "No signal. You can start duty when it's back.",
  });
});

test("ejeepHomeState: a paused run list is neither loading nor 'no e-jeep yet'", () => {
  const service = { id: 1 };
  const q = { service: undefined as unknown, refused: false, failed: false, view: "loading" as const, profileView: "fresh" as const };
  assert.equal(ejeepHomeState(q), "loading");
  assert.equal(ejeepHomeState({ ...q, view: "no_signal" }), "no_signal");
  assert.equal(ejeepHomeState({ ...q, profileView: "no_signal" }), "no_signal");
  // Saved runs show with or without signal, also after one failed request.
  assert.equal(ejeepHomeState({ ...q, service, view: "saved", profileView: "no_signal" }), "ready");
  assert.equal(ejeepHomeState({ ...q, service, view: "fresh", failed: true }), "ready");
  // "No e-jeep yet" only when the server says so now.
  assert.equal(ejeepHomeState({ ...q, service: null, view: "fresh" }), "not_assigned");
  assert.equal(ejeepHomeState({ ...q, service: null, view: "saved" }), "no_signal");
  assert.equal(ejeepHomeState({ ...q, service: null, view: "fresh", failed: true }), "error");
  assert.equal(ejeepHomeState({ ...q, view: "error", failed: true }), "error");
  assert.equal(ejeepHomeState({ ...q, profileView: "error" }), "error");
  // Not this driver's runs any more: the saved ones go too.
  assert.equal(ejeepHomeState({ ...q, service, view: "fresh", failed: true, refused: true }), "error");
});

test("wiring: the e-jeep's day list without signal, and Start duty before the profile", () => {
  const panel = read("../components/FixedLoopOperatorPanel.tsx").replace(/\r\n/g, "\n");
  const sheet = read("../components/ejeep/EjeepSheet.tsx").replace(/\r\n/g, "\n");
  assert.match(sheet, /title="No signal"\s*body="Trips for this day will load when it's back\."/);
  // "No trips" only for the server's own answer.
  assert.match(panel, /tripsView=\{departuresView\}/);
  assert.match(sheet, /tripsView === "fresh" \? \(\s*<Card padding=\{0\}>\s*<StateView\s*kind="empty"[\s\S]{0,80}No trips on this day/);
  assert.equal(sheet.split("No trips").length - 1, 1);
  // The chosen trip too: without signal, and never opened before, it was a blank space.
  assert.match(panel, /const manifestView = useDataView\(manifest\);/);
  assert.match(panel, /manifestView=\{manifestView\}\s*manifestFailed=\{manifest\.isError\}/);
  assert.match(sheet, /run && manifestView === "no_signal" && \([\s\S]{0,160}title="No signal"\s*body="This trip will load when it's back\."/);
  assert.match(sheet, /run && manifestView === "loading" && \(/);
  // Bookings from the phone do not look like the bookings of now.
  assert.match(sheet, /run && manifestView === "saved" && !manifestFailed && \([\s\S]{0,120}\{NO_SIGNAL_BANNER\}/);
  assert.match(sheet, /run && manifestFailed && manifestView !== "no_signal" && \(/);
  assert.match(sheet, /body=\{manifestView === "saved" \? "Check your signal and try again\." : "Please try again\."\}/);
  assert.match(panel, /startDisabled: start\.disabled, note: start\.note \?\?/);
  // Both places of "Start duty": the big switch and the small button during a trip.
  const bar = read("../components/ejeep/EjeepBottomBar.tsx").replace(/\r\n/g, "\n");
  assert.match(bar, /disabled=\{main\.action === "start_duty" && duty\.startDisabled\}/);
  assert.match(bar, /disabled=\{bar\.duty === "start_duty" && duty\.startDisabled\}/);
  assert.match(bar, /main\.action === "start_duty" \? duty\.note/);
});

test("wiring: the LGU home decides from lguHomeView, with no e-jeep guess and SOS in the waiting view", () => {
  const home = read("../app/(tabs)/index.tsx").replace(/\r\n/g, "\n");
  assert.doesNotMatch(home, /\?\? "ejeep"/);
  assert.doesNotMatch(home, /if \(profile\.isLoading\)\s*return/);
  assert.match(home, /const view = lguHomeView\(\{/);
  assert.match(home, /profileLoaded: !!profile\.data/);
  assert.match(home, /profilePaused: profile\.fetchStatus === "paused"/);
  assert.match(home, /savedEjeepService: !!savedRuns\.data\?\.service/);
  // The saved run list is only read from the device here, never fetched.
  assert.match(home, /const savedRuns = useListFixedLoopOperatorRuns\([^;]*enabled: false/);
  const waiting = home.slice(home.indexOf('view === "waiting"'));
  assert.match(waiting.slice(0, 900), /title="No signal"[\s\S]*when it's back\.[\s\S]*leading=\{<SosButton/);
  // End duty always works: also while the account loads, or when it could not be loaded.
  const lgu = home.slice(home.indexOf("function useEndDuty"), home.indexOf("function OnDemandDriveScreen"));
  assert.match(lgu, /if \(driver\.duty !== "on"\) return undefined;[\s\S]{0,200}title: WORDS\.end[\s\S]{0,80}driver\.goOffline\(\)/);
  // A driver with an e-trike route on the phone is asked first; the e-jeep is not.
  assert.match(lgu, /const \{ endDuty, question \} = useEtrikeEndDuty\(!!savedRoute, view\);/);
  assert.match(lgu, /endDuty: endDuty && asks \? \{ \.\.\.endDuty, onPress: press\(\(\) => setAsking\(true\)\) \} : endDuty,/);
  const ejeep = lgu.slice(lgu.indexOf("function EjeepRunsContent"));
  assert.match(ejeep, /const endDuty = useEndDuty\(\);/);
  assert.doesNotMatch(ejeep, /question/);
  const views = lgu.split("<StateView").slice(1).map((v) => v.slice(0, v.indexOf("/>\n")));
  assert.equal(views.length, 5);
  for (const v of views) {
    assert.match(v, /secondaryAction=\{endDuty\}/, v);
    assert.match(v, /leading=\{<SosButton/, v);
  }
  assert.equal(lgu.match(/<AssignmentErrorView\s/g)?.length, 2);
  assert.equal(lgu.match(/<AssignmentErrorView\s+endDuty=\{endDuty\}/g)?.length, 2);
  // A profile that failed without signal is asked for again by itself.
  assert.match(home, /refetchInterval: \(query\) => noAnswerRetryMs\(query\.state\)/);
  assert.match(home, /savedEtrikeRoute: savedRoute === undefined \? undefined : savedRoute !== null/);
  assert.match(home, /view === "etrike" \? <EtrikeRoutePanel \/> : <EjeepRunsContent \/>/);
});
