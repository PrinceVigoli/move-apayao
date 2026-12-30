import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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
 * be added here deliberately.
 */
const MUNICIPAL_ROUTES = [
  "GET /admin/drivers/applications",
  "GET /admin/drivers/live",
  "GET /admin/drivers/:id",
  "PATCH /admin/drivers/:id/approval",
  // Part 15: a municipal admin sees their own town's shift checks.
  "GET /admin/shift-checks",
  // Part 17: a municipal admin sees and acknowledges their own town's SOS.
  // Resolving (PATCH /incidents/:id) stays provincial.
  "GET /admin/sos/active",
  "GET /admin/sos/:id",
  "GET /admin/sos/:id/trail",
  "POST /admin/sos/:id/acknowledge",
  // The test of the SOS email goes only to the signed-in admin's own address.
  "POST /admin/sos/test-email",
  // Part 18: viewing their own town's driver's earnings / work summary.
  "GET /admin/drivers/:id/earnings",
  "GET /admin/drivers/:id/work-summary",
  // Part 19: the same driver's trip history export, own town only.
  "GET /admin/drivers/:id/trips/export",
  // Part 14 / Task 35: the five reports, filtered in SQL to their own town.
  "GET /admin/reports/:report",
  // Office phone (owner, 2026-12-24): reads the provincial number and their own
  // town's; the route refuses a change to any other area (office-phone.db.test.ts).
  "GET /admin/office-phones",
  "PUT /admin/office-phones/:area",
  // Emergency numbers: every admin reads all of them; the route refuses a
  // change to any other area (emergency-phones.db.test.ts).
  "GET /admin/emergency-phones",
  "PUT /admin/emergency-phones/:area/:kind",
  // Our own list of places: only those of their own town (admin-places.db.test.ts).
  "GET /admin/places",
  "POST /admin/places",
  "PUT /admin/places/:id",
  // What waits for the office: only the new drivers and the missing numbers of their own town (waits.db.test.ts).
  "GET /admin/waits",
];

type Layer = {
  route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Function }> };
  handle: Function & { stack?: Layer[] };
  match: (path: string) => boolean;
};
type Gate = { outcome: "reached" } | { outcome: "refused"; status: number };

/**
 * Every route of the mounted API (routes/index.ts), found by walking the
 * Express router stack, with its full middleware chain: the router-level
 * `router.use(...)` layers of its router that match its path, then the
 * route's own handlers minus the final one.
 */
async function apiRoutes() {
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { default: api } = await import("../routes/index");
  const routes: Array<{ key: string; chain: Function[] }> = [];
  for (const mounted of (api as unknown as { stack: Layer[] }).stack) {
    const layers = mounted.handle.stack;
    assert.ok(layers, "routes/index.ts mounts only routers");
    layers.forEach((layer, i) => {
      if (!layer.route) return;
      const path = layer.route.path;
      const guards = layers.slice(0, i).filter((l) => !l.route && l.match(path)).map((l) => l.handle);
      const own = layer.route.stack.map((h) => h.handle);
      for (const method of Object.keys(layer.route.methods)) {
        routes.push({ key: `${method.toUpperCase()} ${path}`, chain: [...guards, ...own.slice(0, -1)] });
      }
    });
  }
  return routes;
}

/** Runs a chain as `user` (requireAuth assumed done) and reports whether the handler is reached. */
async function runChain(chain: Function[], user: { role: string; municipality?: string | null }): Promise<Gate> {
  const { requireAuth } = await import("../middlewares/auth");
  const limits = await import("./rate-limit");
  const skipped = new Set<Function>([requireAuth, ...Object.values(limits).filter((v) => typeof v === "function")]);
  const req = {
    method: "GET", headers: {}, params: {}, query: {}, body: {}, cookies: {},
    user: { id: "00000000-0000-4000-8000-000000000000", email: "x@example.test", fullName: null, municipality: null, ...user },
  };
  for (const handler of chain) {
    if (skipped.has(handler)) continue;
    const result = await new Promise<"next" | number>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`middleware ${handler.name || "<anonymous>"} neither called next nor responded`)),
        2000,
      );
      const finish = (value: "next" | number) => { clearTimeout(timer); resolve(value); };
      const fail = (err: unknown) => { clearTimeout(timer); reject(err); };
      let status = 200;
      const res = {
        status(code: number) { status = code; return res; },
        json() { finish(status); return res; },
        send() { finish(status); return res; },
        end() { finish(status); return res; },
        setHeader() { return res; }, set() { return res; }, header() { return res; },
      };
      try {
        Promise.resolve(handler(req, res, (err?: unknown) => (err ? fail(err) : finish("next")))).catch(fail);
      } catch (err) {
        fail(err);
      }
    });
    if (result !== "next") return { outcome: "refused", status: result };
  }
  return { outcome: "reached" };
}

/**
 * Route-deny test (M1). Walks the live Express stack, so a new route file or
 * a `router.use` guard is covered without editing this test. A route is a
 * staff route when its path starts with /admin, or when an admin, superadmin
 * or developer gets through its middleware but a passenger and a driver
 * don't. A municipal admin must be refused (403) on every staff route except
 * the Part 14 allow-list, where it must get through.
 */
test("every staff route refuses a municipal admin except the Part 14 requireAdminScope() routes", async () => {
  const routes = await apiRoutes();
  assert.ok(routes.length > 100, `found ${routes.length} routes`);
  const municipal = { role: "municipal_admin", municipality: "Luna" };
  const reached: string[] = [];
  let staffRoutes = 0;
  for (const { key, chain } of routes) {
    const asMunicipal = await runChain(chain, municipal);
    if (asMunicipal.outcome === "reached") reached.push(key);
    const path = key.split(" ")[1]!;
    const staffPasses = await Promise.all(["admin", "superadmin", "developer"].map((role) => runChain(chain, { role })));
    const publicPasses = await Promise.all(["passenger", "driver"].map((role) => runChain(chain, { role })));
    const isStaff =
      path.startsWith("/admin") ||
      (staffPasses.some((g) => g.outcome === "reached") && publicPasses.every((g) => g.outcome === "refused"));
    if (!isStaff) continue;
    staffRoutes++;
    if (MUNICIPAL_ROUTES.includes(key)) {
      assert.equal(asMunicipal.outcome, "reached", `${key} must admit a municipal admin`);
      assert.equal(publicPasses.every((g) => g.outcome === "refused"), true, `${key} must refuse passengers and drivers`);
    } else {
      assert.deepEqual(asMunicipal, { outcome: "refused", status: 403 }, `${key} must refuse a municipal admin`);
    }
  }
  assert.ok(staffRoutes > 40, `found ${staffRoutes} staff routes`);
  // Every allow-listed route exists and is reachable; nothing else /admin is.
  for (const key of MUNICIPAL_ROUTES) assert.ok(reached.includes(key), `${key} is mounted`);
  assert.deepEqual(reached.filter((k) => k.split(" ")[1]!.startsWith("/admin")).sort(), [...MUNICIPAL_ROUTES].sort());
});

test("no route file names municipal_admin in a requireRole list or an inline role check", () => {
  const dir = new URL("../routes/", import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  assert.ok(files.length >= 32);
  for (const file of files) {
    const src = readFileSync(new URL(file, dir), "utf8");
    assert.doesNotMatch(src, /requireRole\([^)]*municipal_admin/, `${file} must not pass municipal_admin to requireRole`);
    // (admin-users.ts compares the *requested* role in its body; that is not a grant.)
    assert.doesNotMatch(src, /user\??\.role\s*[!=]==?\s*["']municipal_admin/, `${file} must not grant by an inline role check`);
  }
});
