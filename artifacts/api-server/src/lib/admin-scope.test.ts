import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Request, Response } from "express";
import { PgDialect } from "drizzle-orm/pg-core";
import { APAYAO_MUNICIPALITIES, driverProfilesTable } from "@workspace/db";
import {
  canActOnDriver,
  driverScopeCondition,
  isMunicipality,
  municipalitySetOutcome,
  requireAdminScope,
  scopeFor,
  type AdminScope,
} from "./admin-scope";
import { requireRole } from "../middlewares/auth";

const LUNA: AdminScope = { kind: "municipality", municipality: "Luna" };
const PROVINCE: AdminScope = { kind: "province" };

test("the municipality list is the seven towns of Apayao, code = display name", () => {
  assert.deepEqual(
    [...APAYAO_MUNICIPALITIES],
    ["Calanasan", "Conner", "Flora", "Kabugao", "Luna", "Pudtol", "Santa Marcela"],
  );
  assert.equal(isMunicipality("Santa Marcela"), true);
  assert.equal(isMunicipality("luna"), false, "case-sensitive: the code is the display name");
  assert.equal(isMunicipality(null), false);
  assert.equal(isMunicipality(""), false);
});

test("scopeFor: provincial admins get the province, a municipal admin their town, others nothing", () => {
  assert.deepEqual(scopeFor({ role: "admin", municipality: null }), PROVINCE);
  assert.deepEqual(scopeFor({ role: "superadmin" }), PROVINCE);
  // A provincial admin's stray municipality never narrows or widens anything.
  assert.deepEqual(scopeFor({ role: "admin", municipality: "Luna" }), PROVINCE);
  assert.deepEqual(scopeFor({ role: "municipal_admin", municipality: "Luna" }), LUNA);
  // Fail closed: a municipal admin without a valid town has no scope at all.
  assert.equal(scopeFor({ role: "municipal_admin", municipality: null }), null);
  assert.equal(scopeFor({ role: "municipal_admin" }), null);
  assert.equal(scopeFor({ role: "municipal_admin", municipality: "Manila" }), null);
  for (const role of ["passenger", "driver_applicant", "driver", "developer", "unknown"]) {
    assert.equal(scopeFor({ role, municipality: "Luna" }), null, role);
  }
});

test("canActOnDriver: province acts on anyone; a municipal admin only on their own town", () => {
  assert.equal(canActOnDriver(PROVINCE, "Luna"), true);
  assert.equal(canActOnDriver(PROVINCE, null), true);
  assert.equal(canActOnDriver(LUNA, "Luna"), true);
  assert.equal(canActOnDriver(LUNA, "Pudtol"), false, "a different town");
  assert.equal(canActOnDriver(LUNA, null), false, "a driver with no municipality yet");
  assert.equal(canActOnDriver(LUNA, undefined), false);
  assert.equal(canActOnDriver(null, "Luna"), false, "no scope never acts");
});

test("driverScopeCondition: no filter for the province, an equality for a town, false for no scope", () => {
  const dialect = new PgDialect();
  assert.equal(driverScopeCondition(PROVINCE, driverProfilesTable.municipality), undefined);
  const town = dialect.sqlToQuery(driverScopeCondition(LUNA, driverProfilesTable.municipality)!);
  assert.match(town.sql, /"driver_profiles"\."municipality" = \$1/);
  assert.deepEqual(town.params, ["Luna"]);
  const none = dialect.sqlToQuery(driverScopeCondition(null, driverProfilesTable.municipality)!);
  assert.equal(none.sql, "false");
});

test("municipalitySetOutcome (A12): set once, idempotent retry, conflict after", () => {
  assert.equal(municipalitySetOutcome(null, "Luna"), "set");
  assert.equal(municipalitySetOutcome("Luna", "Luna"), "unchanged");
  assert.equal(municipalitySetOutcome("Pudtol", "Luna"), "conflict");
});

type MiddlewareResult = { passed: boolean; status: number; scope: AdminScope | undefined };

function runRequireAdminScope(user: { role: string; municipality?: string | null }): MiddlewareResult {
  const req = { user: { id: "u", email: "e", fullName: null, municipality: null, ...user } } as unknown as Request;
  let passed = false;
  let status = 0;
  const res = { status(code: number) { status = code; return this; }, json() {} } as unknown as Response;
  requireAdminScope()(req, res, () => { passed = true; });
  return { passed, status, scope: (req as Request & { adminScope?: AdminScope }).adminScope };
}

function runRequireRole(role: string, ...roles: string[]): boolean {
  let passed = false;
  const res = { status() { return this; }, json() {} } as unknown as Response;
  requireRole(...roles)({ user: { role } } as unknown as Request, res, () => { passed = true; });
  return passed;
}

/**
 * Role / power matrix (Part 14). A municipal admin has view, approve and
 * reports, through requireAdminScope() routes only. Every requireRole("admin")
 * route keeps refusing it, and it never inherits superadmin powers.
 */
test("role / power matrix", () => {
  const matrix: Array<{ role: string; municipality?: string | null; admin: boolean; superadmin: boolean; scope: AdminScope | null }> = [
    { role: "superadmin", admin: true, superadmin: true, scope: PROVINCE },
    { role: "admin", admin: true, superadmin: false, scope: PROVINCE },
    { role: "municipal_admin", municipality: "Luna", admin: false, superadmin: false, scope: LUNA },
    { role: "municipal_admin", municipality: null, admin: false, superadmin: false, scope: null },
    { role: "developer", admin: false, superadmin: false, scope: null },
    { role: "driver", admin: false, superadmin: false, scope: null },
    { role: "driver_applicant", admin: false, superadmin: false, scope: null },
    { role: "passenger", admin: false, superadmin: false, scope: null },
  ];
  for (const row of matrix) {
    const label = `${row.role}/${row.municipality ?? "-"}`;
    assert.equal(runRequireRole(row.role, "admin"), row.admin, `${label} requireRole(admin)`);
    assert.equal(
      runRequireRole(row.role, "driver", "admin"),
      row.admin || row.role === "driver",
      `${label} requireRole(driver, admin)`,
    );
    assert.equal(runRequireRole(row.role, "superadmin"), row.superadmin, `${label} requireRole(superadmin)`);
    const scoped = runRequireAdminScope({ role: row.role, municipality: row.municipality });
    assert.equal(scoped.passed, row.scope !== null, `${label} requireAdminScope passes`);
    assert.equal(scoped.status, row.scope !== null ? 0 : 403, `${label} requireAdminScope status`);
    assert.deepEqual(scoped.scope, row.scope ?? undefined, `${label} req.adminScope`);
  }
});

test("migration 0018 checks exactly the municipality list on both columns", () => {
  const src = readFileSync(new URL("../../../../lib/db/drizzle/0018_municipal_admin.sql", import.meta.url), "utf8");
  const list = APAYAO_MUNICIPALITIES.map((m) => `'${m}'`).join(", ");
  assert.ok(src.includes(`"users"."municipality" in (${list})`));
  assert.ok(src.includes(`"driver_profiles"."municipality" in (${list})`));
  assert.match(src, /users_role_check" CHECK \([^)]*'municipal_admin'\)/);
  assert.match(src, /"users"\."role" <> 'municipal_admin' or "users"\."municipality" is not null/);
});

test("trip chat stays fail-closed for a municipal admin (Part 14 grants no chat access)", async () => {
  const { chatAdminScope } = await import("./chat-db");
  assert.deepEqual(chatAdminScope({ id: "a", role: "admin" }), PROVINCE);
  assert.deepEqual(chatAdminScope({ id: "s", role: "superadmin" }), PROVINCE);
  const municipal = { id: "m", role: "municipal_admin", municipality: "Luna" };
  assert.equal(chatAdminScope(municipal), null);
});

test("a municipal admin may sign in to the dashboard", async () => {
  const { DASHBOARD_ROLES } = await import("../routes/auth");
  assert.equal(DASHBOARD_ROLES.has("municipal_admin"), true);
  for (const role of ["passenger", "driver", "driver_applicant"]) assert.equal(DASHBOARD_ROLES.has(role), false);
});

test("register: municipality is one of the towns; the handler requires it from the new driver apps", async () => {
  const { RegisterBody } = await import("../routes/auth");
  const base = {
    email: "d@example.test", password: "password123", fullName: "D", role: "driver_applicant",
    vehicleType: "e-trike", licenseNumber: "L", plateNumber: "P", acceptedTerms: true,
  };
  assert.equal(RegisterBody.parse({ ...base, municipality: "Santa Marcela" }).municipality, "Santa Marcela");
  assert.equal(RegisterBody.safeParse({ ...base, municipality: "Tuguegarao" }).success, false);
  // Optional in the schema so the installed app (no X-Move-App) keeps working.
  assert.equal(RegisterBody.safeParse(base).success, true);
  const src = readFileSync(new URL("../routes/auth.ts", import.meta.url), "utf8");
  assert.match(src, /callerApp && body\.role === "driver_applicant" && !body\.municipality/);
});

test("account deletion keeps driver_profiles.municipality and rejects staff accounts (rule 23)", () => {
  const src = readFileSync(new URL("../routes/account-deletion.ts", import.meta.url), "utf8");
  const profileUpdate = src.match(/update driver_profiles set ([^`]*) where user_id/)?.[1] ?? "";
  assert.ok(profileUpdate.length > 0, "the driver profile anonymisation is present");
  assert.doesNotMatch(profileUpdate, /municipality/, "the town is kept for scoped reports");
  // municipal_admin (users.municipality) is staff: outside the consumer deletion flow.
  assert.match(src, /\["passenger","driver","driver_applicant"\]\.includes\(user\.role\)/);
});

/**
 * The only routes a municipal admin may reach. Everything else stays
 * provincial (requireRole("admin")), so a new requireAdminScope() route must
 * be added here deliberately. Reports (Task 35) will extend this list.
 */
const MUNICIPAL_ROUTES = [
  "drivers.ts GET /admin/drivers/applications",
  "drivers.ts GET /admin/drivers/live",
  "drivers.ts GET /admin/drivers/:id",
  "drivers.ts PATCH /admin/drivers/:id/approval",
];

test("requireAdminScope() guards exactly the Part 14 municipal routes", () => {
  const routeFiles = [
    "account-deletion", "admin-users", "analytics", "audit-logs", "auth", "charging-stations", "docs",
    "drivers", "environment", "fare-policy", "feedback", "fixed-loop", "fixed-loop-live", "gis", "health",
    "incidents", "iot", "loops", "navigation", "notifications", "passenger-ratings", "passenger-sharing",
    "places", "subscriptions", "terminals", "trackers", "tracking", "trip-chat", "trips", "walk-up-trips",
    "wallet", "weather",
  ];
  const found: string[] = [];
  for (const name of routeFiles) {
    const src = readFileSync(new URL(`../routes/${name}.ts`, import.meta.url), "utf8");
    // A route registration is `router.<verb>(` + path, then its middleware up to `async`.
    const re = /router\.(get|post|put|patch|delete)\(\s*"([^"]+)",([\s\S]*?)async \(/g;
    for (const m of src.matchAll(re)) {
      if (m[3]!.includes("requireAdminScope(")) found.push(`${name}.ts ${m[1]!.toUpperCase()} ${m[2]}`);
    }
    // Nothing names the municipal role in a requireRole list.
    assert.doesNotMatch(src, /requireRole\([^)]*municipal_admin/, `${name}.ts must not pass municipal_admin to requireRole`);
  }
  assert.deepEqual(found.sort(), [...MUNICIPAL_ROUTES].sort());
});
