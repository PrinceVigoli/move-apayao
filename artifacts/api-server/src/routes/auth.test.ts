import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import { getTableColumns } from "drizzle-orm";
import express from "express";
import nodemailer from "nodemailer";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
  db,
  driverProfilesTable,
  gpsDevicesTable,
  gisRouteCandidatesTable,
  loopStopsTable,
  subscriptionsTable,
  tripRatingsTable,
  tripsTable,
  usersTable,
  vehicleDriverAssignmentsTable,
  vehicleLocationPointsTable,
} from "@workspace/db";
import authRouter, { RegisterBody, officePasswordProblem } from "./auth";
import { signInSearch } from "../lib/sign-in";
import { canAccessAnyRole, hasProvincialAdminAccess } from "../middlewares/auth";

const baseRegistration = {
  email: "person@example.com",
  password: "a sufficiently long password",
  fullName: "Test Person",
  acceptedTerms: true as const,
};

test("public registration cannot grant privileged roles", () => {
  assert.equal(RegisterBody.safeParse({ ...baseRegistration, role: "driver" }).success, false);
  assert.equal(RegisterBody.safeParse({ ...baseRegistration, role: "admin" }).success, false);
  assert.equal(RegisterBody.safeParse({ ...baseRegistration, role: "superadmin" }).success, false);
  assert.equal(RegisterBody.safeParse({ ...baseRegistration, role: "developer" }).success, false);
});

test("only admin and superadmin inherit provincial administration access", () => {
  assert.equal(hasProvincialAdminAccess("admin"), true);
  assert.equal(hasProvincialAdminAccess("superadmin"), true);
  assert.equal(hasProvincialAdminAccess("developer"), false);
  assert.equal(hasProvincialAdminAccess("driver"), false);
});

test("GIS roles exclude provincial admins while superadmins inherit admin access", () => {
  const gisRoles = ["developer", "superadmin"];
  assert.equal(canAccessAnyRole("developer", gisRoles), true);
  assert.equal(canAccessAnyRole("superadmin", gisRoles), true);
  assert.equal(canAccessAnyRole("admin", gisRoles), false);
  assert.equal(canAccessAnyRole("superadmin", ["admin"]), true);
  assert.equal(canAccessAnyRole("developer", ["admin"]), false);
});

test("IoT management roles exclude provincial admins", () => {
  const iotRoles = ["developer", "superadmin"];
  assert.equal(canAccessAnyRole("developer", iotRoles), true);
  assert.equal(canAccessAnyRole("superadmin", iotRoles), true);
  assert.equal(canAccessAnyRole("admin", iotRoles), false);
});

test("passengers can register without driver credentials", () => {
  assert.equal(RegisterBody.safeParse({ ...baseRegistration, role: "passenger" }).success, true);
});

test("a new password needs 12 characters for every office account and the usual 8 for the apps", () => {
  for (const role of ["admin", "superadmin", "municipal_admin", "developer"]) {
    assert.equal(officePasswordProblem(role, "k".repeat(11)), "Use at least 12 characters for an office account.", role);
    assert.equal(officePasswordProblem(role, "k".repeat(12)), null, role);
  }
  for (const role of ["passenger", "driver_applicant", "driver"]) {
    assert.equal(officePasswordProblem(role, "k".repeat(8)), null, role);
  }
});

test("a sign-in searches by one thing only: the digits in an email address never find somebody else's phone", () => {
  for (const [typed, email] of [
    ["rosa@example.com", "rosa@example.com"],
    [" Rosa2024@Example.com ", "rosa2024@example.com"],
    ["09171234567@example.com", "09171234567@example.com"],
  ] as const) {
    assert.deepEqual(signInSearch(typed), { by: "email", value: email }, typed);
  }
  for (const [typed, phone] of [
    ["0917 123 4567", "09171234567"],
    [" +63 (917) 123-4567 ", "+639171234567"],
    ["078-8501", "0788501"],
  ] as const) {
    assert.deepEqual(signInSearch(typed), { by: "phone", value: phone }, typed);
  }
});

test("what is neither an email address nor a whole phone number finds nobody", () => {
  for (const typed of ["rosa", "-------", "+++++++", "   ", "2024---", "123 456", "+123456"]) {
    assert.equal(signInSearch(typed), null, typed);
  }
});

test("a phone number without at least 7 digits is refused, whatever else is typed", () => {
  const problem = (phone: string) =>
    RegisterBody.safeParse({ ...baseRegistration, role: "passenger", phone }).error?.issues[0]?.message ?? null;
  for (const phone of ["-------", "2024---", "+63 (0) - 12", "123456", "+123456", ""]) {
    assert.equal(problem(phone), "Type the whole phone number.", phone);
  }
  for (const phone of ["0788501", "0917 123 4567", "+63 (917) 123-4567"]) assert.equal(problem(phone), null, phone);
  assert.equal(problem("0917x1234567"), "Phone number contains invalid characters");
});

/** The routes of this file on a server of their own, and what the database is asked: it is played here. */
async function play(t: TestContext, answer: (text: string) => unknown[][], outside: (text: string) => unknown[][]) {
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const pool = (db as unknown as { $client: { connect: () => unknown; query: () => unknown } }).$client;
  const asks = { connections: 0 };
  t.mock.method(pool, "connect", async () => {
    asks.connections++;
    return { query: async ({ text }: { text: string }) => ({ rows: answer(text) }), release() {} };
  });
  t.mock.method(pool, "query", async ({ text }: { text: string }) => ({ rows: outside(text) }));
  const quiet = { error() {}, warn() {} };
  const server = express().use(express.json(), (req, _res, next) => ((req.log = quiet as never), next()), authRouter).listen(0);
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const post = (path: string, body: unknown) =>
    fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json", connection: "close" }, body: JSON.stringify(body) });
  return { asks, post };
}

test("the link from before works until the email with the new one has left; a link that never left does not count", async (t) => {
  Object.assign(process.env, { SMTP_HOST: "smtp.test", SMTP_USER: "office", SMTP_PASS: "made-up" });
  const steps: string[] = [];
  let refusal: string | null = null;
  t.mock.method(nodemailer, "createTransport", () => ({
    sendMail: async () => {
      steps.push("email");
      if (refusal) throw Object.assign(new Error("no"), { code: refusal });
    },
  }));
  const person = Object.keys(getTableColumns(usersTable)).map((name) => ({ id: "p-1", email: "rosa@example.com", role: "admin", isActive: true })[name] ?? null);
  const answer = (text: string): unknown[][] => {
    if (/^insert into "password_reset_tokens"/.test(text)) steps.push("saved");
    if (/^update "password_reset_tokens"/.test(text)) steps.push("older ones end");
    if (/^delete from "password_reset_tokens"/.test(text)) steps.push("taken away");
    if (/count\(\*\)/.test(text)) return [[0]];
    return /^select .* from "users"/.test(text) ? [person] : [["l-2"]];
  };
  const { post } = await play(t, answer, answer);
  for (const [code, then] of [[null, ["older ones end"]], ["ECONNECTION", ["taken away"]], ["unknown", ["taken away"]], ["EENVELOPE", []]] as const) {
    refusal = code;
    steps.length = 0;
    assert.equal((await post("/auth/forgot-password", { email: "rosa@example.com" })).status, 200);
    assert.deepEqual(steps, ["saved", "email", ...then], String(code));
  }
});

// Ten renewals that each hold a connection and wait for a second one would leave
// the server without any for seconds, also for the SOS of a driver.
test("a renewal of the sign-in takes one database connection only", async (t) => {
  const person = { id: "11111111-1111-4111-8111-111111111111", email: "rosa@example.com", role: "admin", is_active: true };
  const answer = (text: string): unknown[][] => {
    if (/from "refresh_tokens"/.test(text)) return [["s-1", person.id, "hash", new Date(Date.now() + 60_000), null, null, null, new Date()]];
    if (/^select .* from "users"/.test(text)) return [/"email"/.test(text) ? Object.values(person) : [person.id]];
    if (/^update "refresh_tokens" .* returning/.test(text)) return [["s-1"]];
    return [];
  };
  const { asks, post } = await play(t, answer, () => { throw new Error("a second connection"); });
  const renewed = await post("/auth/refresh", { refreshToken: "a token of this person" });
  assert.equal(renewed.status, 200);
  assert.ok((await renewed.json() as { accessToken: string }).accessToken);
  assert.equal(asks.connections, 1);
});

test("registration requires explicit acceptance of terms", () => {
  assert.equal(
    RegisterBody.safeParse({ ...baseRegistration, acceptedTerms: false, role: "passenger" }).success,
    false,
  );
});

test("driver applications require vehicle, plate, and licence details", () => {
  assert.equal(
    RegisterBody.safeParse({ ...baseRegistration, role: "driver_applicant" }).success,
    false,
  );
  assert.equal(
    RegisterBody.safeParse({
      ...baseRegistration,
      role: "driver_applicant",
      vehicleType: "e-trike",
      plateNumber: "ABC 1234",
      licenseNumber: "N01-23-456789",
    }).success,
    true,
  );
});

test("trip ratings have a database-enforced trip/rater uniqueness constraint", () => {
  const index = getTableConfig(tripRatingsTable).indexes.find(
    (candidate) => candidate.config.name === "trip_ratings_trip_rater_unique_idx",
  );
  assert.ok(index);
  assert.equal(index.config.unique, true);
  assert.deepEqual(
    index.config.columns.map((column) => ("name" in column ? column.name : "expression")),
    ["trip_id", "rater_id"],
  );
});

test("trip ratings and active passenger bookings have database safety constraints", () => {
  const ratingChecks = getTableConfig(tripRatingsTable).checks.map((item) => item.name);
  assert.ok(ratingChecks.includes("trip_ratings_rating_range_check"));
  assert.ok(ratingChecks.includes("trip_ratings_different_users_check"));

  const passengerIndex = getTableConfig(tripsTable).indexes.find(
    (candidate) => candidate.config.name === "trips_active_passenger_unique_idx",
  );
  assert.ok(passengerIndex);
  assert.equal(passengerIndex.config.unique, true);
});

test("dispatch and administration invariants are enforced by the database schema", () => {
  const driverColumns = getTableConfig(driverProfilesTable).columns;
  const shiftColumn = driverColumns.find((column) => column.name === "is_on_shift");
  assert.ok(shiftColumn);
  assert.equal(shiftColumn.notNull, true);

  const activeSubscription = getTableConfig(subscriptionsTable).indexes.find(
    (candidate) => candidate.config.name === "subscriptions_one_active_per_user_idx",
  );
  assert.ok(activeSubscription);
  assert.equal(activeSubscription.config.unique, true);

  const orderedStops = getTableConfig(loopStopsTable).indexes.find(
    (candidate) => candidate.config.name === "loop_stops_route_sequence_idx",
  );
  assert.ok(orderedStops);
  assert.equal(orderedStops.config.unique, true);

  const gisChecks = getTableConfig(gisRouteCandidatesTable).checks.map((item) => item.name);
  assert.ok(gisChecks.includes("gis_route_candidates_status_check"));
  assert.ok(gisChecks.includes("gis_route_candidates_confidence_check"));
});

test("IoT devices, assignments, and telemetry have database concurrency guards", () => {
  const activeDevice = getTableConfig(gpsDevicesTable).indexes.find(
    (candidate) => candidate.config.name === "gps_devices_active_vehicle_idx",
  );
  const activeVehicleAssignment = getTableConfig(vehicleDriverAssignmentsTable).indexes.find(
    (candidate) => candidate.config.name === "vehicle_driver_assignments_active_vehicle_idx",
  );
  const activeDriverAssignment = getTableConfig(vehicleDriverAssignmentsTable).indexes.find(
    (candidate) => candidate.config.name === "vehicle_driver_assignments_active_driver_idx",
  );
  const uniqueDeviceEvent = getTableConfig(vehicleLocationPointsTable).indexes.find(
    (candidate) => candidate.config.name === "vehicle_location_points_device_event_idx",
  );

  for (const index of [
    activeDevice,
    activeVehicleAssignment,
    activeDriverAssignment,
    uniqueDeviceEvent,
  ]) {
    assert.ok(index);
    assert.equal(index.config.unique, true);
  }
});

test("register accepts an old body without privacy fields", () => {
  const r = RegisterBody.safeParse({ ...baseRegistration, role: "passenger" });
  assert.equal(r.success, true);
});

test("register accepts the privacy consent fields and rejects bad ones", () => {
  const base = { ...baseRegistration, role: "passenger" as const };
  assert.equal(
    RegisterBody.safeParse({ ...base, acceptedPrivacy: true, privacyVersion: "2026-11-04", ageConfirmed: true })
      .success,
    true,
  );
  assert.equal(RegisterBody.safeParse({ ...base, acceptedPrivacy: false, privacyVersion: "2026-11-04" }).success, false);
  assert.equal(RegisterBody.safeParse({ ...base, acceptedPrivacy: true }).success, false);
  assert.equal(RegisterBody.safeParse({ ...base, acceptedPrivacy: true, privacyVersion: "2099-01-01" }).success, false);
  assert.equal(RegisterBody.safeParse({ ...base, ageConfirmed: false }).success, false);
});

test("register rejects a non-ISO or too-new termsVersion and privacyVersion", () => {
  const base = { ...baseRegistration, role: "passenger" as const };
  for (const v of ["zzz", "9999", "2026-1-5"]) {
    assert.equal(RegisterBody.safeParse({ ...base, termsVersion: v }).success, false, v);
  }
  assert.equal(RegisterBody.safeParse({ ...base, termsVersion: "2999-01-01" }).success, false);
  assert.equal(RegisterBody.safeParse({ ...base, termsVersion: "2026-10-30" }).success, true);
  assert.equal(RegisterBody.safeParse(base).success, true);
  assert.equal(
    RegisterBody.safeParse({ ...base, acceptedPrivacy: true, privacyVersion: "zzz" }).success,
    false,
  );
});
