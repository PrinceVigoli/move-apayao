import assert from "node:assert/strict"
import test from "node:test"
import {
  GIS_PATH,
  PROVINCIAL_PATHS,
  canOpenPath,
  driverDetailId,
  driverDetailPath,
  homePathFor,
  isDashboardRole,
  isProvincialAdmin,
  matchesMunicipality,
  navPathsFor,
  normalisePath,
  roleLabel,
} from "./admin-access"

const ALL_PATHS = [...PROVINCIAL_PATHS, GIS_PATH]

test("municipal admin nav is Drivers only: no fleet map, no reports yet", () => {
  assert.deepEqual(navPathsFor("municipal_admin"), ["/drivers"])
  assert.ok(!navPathsFor("municipal_admin").includes("/fleet"))
})

test("allow matrix: municipal admin may open only Drivers and driver detail", () => {
  for (const path of ALL_PATHS) {
    assert.equal(canOpenPath("municipal_admin", path), path === "/drivers", path)
  }
  assert.equal(canOpenPath("municipal_admin", "/drivers/abc-123"), true)
  assert.equal(canOpenPath("municipal_admin", "/drivers/"), true)
  assert.equal(canOpenPath("municipal_admin", "/drivers?tab=applications"), true)
  assert.equal(canOpenPath("municipal_admin", "/drivers/abc/trips"), false)
  assert.equal(canOpenPath("municipal_admin", "/terminals"), false)
  assert.equal(canOpenPath("municipal_admin", "/reports"), false)
  assert.equal(canOpenPath("municipal_admin", "/no-such-page"), false)
})

test("allow matrix: provincial roles", () => {
  for (const path of PROVINCIAL_PATHS) {
    assert.equal(canOpenPath("admin", path), true, path)
    assert.equal(canOpenPath("superadmin", path), true, path)
    assert.equal(canOpenPath("developer", path), false, path)
  }
  assert.equal(canOpenPath("admin", GIS_PATH), false)
  assert.equal(canOpenPath("superadmin", GIS_PATH), true)
  assert.equal(canOpenPath("developer", GIS_PATH), true)
  assert.equal(canOpenPath("admin", "/drivers/abc"), true)
})

test("allow matrix: unknown or missing roles open nothing", () => {
  for (const role of [null, undefined, "passenger", "driver", "driver_applicant", "Municipal_Admin"]) {
    assert.deepEqual(navPathsFor(role), [], String(role))
    for (const path of ALL_PATHS) assert.equal(canOpenPath(role, path), false, `${role} ${path}`)
  }
})

test("nav lists every page for provincial roles, GIS only for superadmin and developer", () => {
  assert.deepEqual(navPathsFor("admin"), [...PROVINCIAL_PATHS])
  assert.deepEqual(navPathsFor("superadmin"), ALL_PATHS)
  assert.deepEqual(navPathsFor("developer"), [GIS_PATH])
  // Every nav entry a role sees is also a path it may open.
  for (const role of ["admin", "superadmin", "developer", "municipal_admin"]) {
    for (const path of navPathsFor(role)) assert.ok(canOpenPath(role, path), `${role} ${path}`)
  }
})

test("home path per role", () => {
  assert.equal(homePathFor("municipal_admin"), "/drivers")
  assert.equal(homePathFor("developer"), GIS_PATH)
  assert.equal(homePathFor("admin"), "/")
  assert.equal(homePathFor("superadmin"), "/")
  assert.ok(canOpenPath("municipal_admin", homePathFor("municipal_admin")))
})

test("header label shows the municipality for a municipal admin", () => {
  assert.equal(roleLabel({ role: "municipal_admin", municipality: "Santa Marcela" }), "Municipal admin · Santa Marcela")
  assert.equal(roleLabel({ role: "municipal_admin", municipality: null }), "Municipal admin")
  assert.equal(roleLabel({ role: "admin" }), "Provincial Admin")
  assert.equal(roleLabel({ role: "superadmin" }), "Superadmin")
  assert.equal(roleLabel(null), "Staff")
})

test("driver detail paths round-trip and reject nested paths", () => {
  assert.equal(driverDetailPath("a b/c"), "/drivers/a%20b%2Fc")
  assert.equal(driverDetailId(driverDetailPath("a b/c")), "a b/c")
  assert.equal(driverDetailId("/drivers"), null)
  assert.equal(driverDetailId("/drivers/x/y"), null)
  assert.equal(driverDetailId("/drivers/%E0%A4%A"), null)
})

test("normalisePath strips query, hash and trailing slash", () => {
  assert.equal(normalisePath("/drivers/?x=1#y"), "/drivers")
  assert.equal(normalisePath("/"), "/")
  assert.equal(normalisePath(""), "/")
})

test("municipality filter: all, none yet, or one town", () => {
  assert.ok(matchesMunicipality("Luna", "all"))
  assert.ok(matchesMunicipality(null, "all"))
  assert.ok(matchesMunicipality(null, "none"))
  assert.ok(!matchesMunicipality("Luna", "none"))
  assert.ok(matchesMunicipality("Luna", "Luna"))
  assert.ok(!matchesMunicipality("Pudtol", "Luna"))
  assert.ok(!matchesMunicipality(null, "Luna"))
})

test("role helpers", () => {
  assert.ok(isDashboardRole("municipal_admin"))
  assert.ok(!isDashboardRole("driver"))
  assert.ok(isProvincialAdmin("admin"))
  assert.ok(isProvincialAdmin("superadmin"))
  assert.ok(!isProvincialAdmin("municipal_admin"))
  assert.ok(!isProvincialAdmin("developer"))
})
