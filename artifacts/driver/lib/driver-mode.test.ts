import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { appForServiceClass, driverModeFor, homeTabTitle, websiteDownloadUrl, workVariantFor } from "./driver-mode";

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
