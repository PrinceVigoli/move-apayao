import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MUNICIPALITY_LABEL,
  MUNICIPALITY_REQUIRED_MESSAGE,
  isMunicipalityChoice,
  needsMunicipalityChoice,
} from "./municipality";
import { NO_ACTIVE_WORK, resolveDriverGate, type DriverGateState } from "./driver-gates";
import { nextSessionLatch, sessionData } from "./session-latch";
import { Municipality } from "../../../lib/api-client-react/src/generated/api.schemas";
import { APAYAO_MUNICIPALITIES } from "../../../lib/db/src/schema/municipalities";

const OPTIONS = Object.values(Municipality);
const driver = (municipality: string | null | undefined, withProfile = true) => ({
  user: { role: "driver" },
  driverProfile: withProfile ? (municipality === undefined ? {} : { municipality }) : undefined,
});

test("the picker offers exactly the seven towns of Part 14, in order", () => {
  assert.deepEqual(OPTIONS, ["Calanasan", "Conner", "Flora", "Kabugao", "Luna", "Pudtol", "Santa Marcela"]);
  assert.deepEqual(OPTIONS, [...APAYAO_MUNICIPALITIES], "generated enum matches the DB constant");
  assert.equal(MUNICIPALITY_LABEL, "Municipality where you operate");
});

test("sign-up copy matches the server's 400 message", async () => {
  const { readFileSync } = await import("node:fs");
  const auth = readFileSync(new URL("../../api-server/src/routes/auth.ts", import.meta.url), "utf8");
  assert.ok(auth.includes(MUNICIPALITY_REQUIRED_MESSAGE));
});

test("needsMunicipalityChoice", () => {
  assert.equal(needsMunicipalityChoice(undefined), false, "profile not fetched this session");
  assert.equal(needsMunicipalityChoice(driver(null)), true, "driver with null municipality");
  assert.equal(needsMunicipalityChoice(driver("Luna")), false, "already chosen");
  assert.equal(needsMunicipalityChoice(driver(undefined)), false, "server without the field never blocks");
  assert.equal(needsMunicipalityChoice(driver(null, false)), false, "no driver profile row");
  assert.equal(
    needsMunicipalityChoice({ user: { role: "driver_applicant" }, driverProfile: { municipality: null } }),
    false,
    "applicants never reach the driver UI",
  );
  assert.equal(needsMunicipalityChoice({ user: { role: "passenger" } }), false);
});

test("isMunicipalityChoice requires one of the offered towns", () => {
  assert.equal(isMunicipalityChoice(null, OPTIONS), false, "required: nothing chosen");
  assert.equal(isMunicipalityChoice(undefined, OPTIONS), false);
  assert.equal(isMunicipalityChoice("", OPTIONS), false);
  assert.equal(isMunicipalityChoice("Manila", OPTIONS), false);
  assert.equal(isMunicipalityChoice("luna", OPTIONS), false, "codes are exact");
  for (const town of OPTIONS) assert.equal(isMunicipalityChoice(town, OPTIONS), true, town);
});

const base: DriverGateState = { wrongApp: false, needsReconsent: false, activeWork: NO_ACTIVE_WORK };

test("municipality gate sits after wrong-app and re-consent, and before location", () => {
  const m = { ...base, needsMunicipality: true };
  assert.equal(resolveDriverGate({ ...m, wrongApp: true }).gate, "wrong_app");
  assert.equal(resolveDriverGate({ ...m, needsReconsent: true }).gate, "reconsent");
  assert.equal(resolveDriverGate({ ...m, locationOff: true }).gate, "municipality");
});

test("idle driver with no municipality: full screen, can't go online (suspended)", () => {
  assert.deepEqual(resolveDriverGate({ ...base, needsMunicipality: true }), {
    gate: "municipality",
    deferred: false,
    blocksNewWork: true,
    stopsBroadcasting: true,
  });
});

test("active work defers the municipality gate to a banner and keeps broadcasting", () => {
  for (const key of ["trip", "run", "walkUp", "sos"] as const) {
    const d = resolveDriverGate({ ...base, needsMunicipality: true, activeWork: { ...NO_ACTIVE_WORK, [key]: true } });
    assert.deepEqual(d, { gate: "municipality", deferred: true, blocksNewWork: true, stopsBroadcasting: false }, key);
  }
  const unknown = resolveDriverGate({ ...base, needsMunicipality: true, activeWork: "unknown" });
  assert.equal(unknown.deferred, true, "never cut a trip on a guess");
});

test("the gate is decided only from a profile fetched this session, and closes once saved", () => {
  const restored = { data: driver(null), isFetchedAfterMount: false, isSuccess: true };
  let latch = nextSessionLatch(false, restored, true);
  // Rule 16: a profile restored from disk never raises (or clears) the gate.
  assert.equal(needsMunicipalityChoice(sessionData(latch, restored)), false);

  const fresh = { data: driver(null), isFetchedAfterMount: true, isSuccess: true };
  latch = nextSessionLatch(latch, fresh, true);
  assert.equal(needsMunicipalityChoice(sessionData(latch, fresh)), true);

  // A failed refetch keeps the last good answer: the gate stays up.
  const failed = { data: driver(null), isFetchedAfterMount: true, isSuccess: false };
  latch = nextSessionLatch(latch, failed, true);
  assert.equal(needsMunicipalityChoice(sessionData(latch, failed)), true);

  // Saved: the profile now carries the town, so the gate is gone for good.
  const saved = { data: driver("Pudtol"), isFetchedAfterMount: true, isSuccess: true };
  latch = nextSessionLatch(latch, saved, true);
  assert.equal(needsMunicipalityChoice(sessionData(latch, saved)), false);

  // A new session (sign out, restart) starts unlatched and re-checks.
  latch = nextSessionLatch(latch, saved, false);
  assert.equal(latch, false);
});
