import assert from "node:assert/strict"
import test from "node:test"
import { GIS_PATH, MUNICIPAL_PATHS, PROVINCIAL_PATHS, WELLNESS_PATH, navPathsFor } from "./admin-access"
import {
  NAV_GROUPS,
  countLabel,
  environmentLabel,
  shortEnvironmentLabel,
  groupNav,
  isFullBleedPath,
  isNavActive,
  navLabelFor,
} from "./nav"

const allHrefs = NAV_GROUPS.flatMap((group) => group.items.map((item) => item.href))

test("every page a role can see has exactly one nav row, except Shift checks, which has none", () => {
  const expected = new Set<string>([...PROVINCIAL_PATHS, WELLNESS_PATH, GIS_PATH])
  expected.delete("/shift-checks")
  assert.equal(allHrefs.length, new Set(allHrefs).size, "no duplicate hrefs")
  assert.deepEqual(new Set(allHrefs), expected)
})

test("groupNav keeps only the role's paths and drops empty groups", () => {
  const municipal = groupNav(navPathsFor("municipal_admin"))
  assert.deepEqual(
    municipal.map((group) => group.id),
    ["live", "drivers", "network", "reports", "admin"],
  )
  assert.deepEqual(
    municipal.flatMap((group) => group.items.map((item) => item.href)).sort(),
    MUNICIPAL_PATHS.filter((path) => path !== "/shift-checks").sort(),
  )

  const developer = groupNav(navPathsFor("developer"))
  assert.deepEqual(developer.map((group) => group.id), ["admin"])
  assert.deepEqual(developer[0]!.items.map((item) => item.href), [GIS_PATH])

  assert.deepEqual(groupNav(navPathsFor(undefined)), [])
})

test("wellness appears only when navPathsFor grants it", () => {
  const has = (paths: string[]) =>
    groupNav(paths).some((group) => group.items.some((item) => item.href === WELLNESS_PATH))
  assert.equal(has(navPathsFor("admin")), false)
  assert.equal(has(navPathsFor("admin", { canViewWellness: true, wellnessOn: true })), true)
  assert.equal(has(navPathsFor("superadmin")), true)
  assert.equal(has(navPathsFor("municipal_admin", { canViewWellness: true })), false)
})

test("SOS comes right after Overview, before the other live pages", () => {
  const live = groupNav(navPathsFor("admin"))[0]!
  assert.deepEqual(live.items.slice(0, 2).map((item) => item.href), ["/", "/sos"])
})

test("isNavActive matches on a segment boundary", () => {
  assert.equal(isNavActive("/", "/"), true)
  assert.equal(isNavActive("/trips", "/"), false)
  assert.equal(isNavActive("/sos", "/sos"), true)
  assert.equal(isNavActive("/sos/12", "/sos"), true)
  assert.equal(isNavActive("/sos-export", "/sos"), false)
  assert.equal(isNavActive("/drivers/abc", "/drivers"), true)
  assert.equal(isNavActive("/drivers-archive", "/drivers"), false)
  assert.equal(isNavActive("/drivers/?tab=x", "/drivers"), true)
  assert.equal(isNavActive("/fleet#map", "/fleet"), true)
})

test("navLabelFor resolves detail pages to their parent", () => {
  assert.equal(navLabelFor("/sos/7"), "SOS alerts")
  assert.equal(navLabelFor("/drivers/u-1"), "Drivers")
  assert.equal(navLabelFor("/"), "Overview")
  assert.equal(navLabelFor("/loops"), "E-jeep")
  assert.equal(navLabelFor("/nope"), null)
})

test("full-bleed pages", () => {
  assert.equal(isFullBleedPath("/fleet"), true)
  assert.equal(isFullBleedPath("/gis-intelligence"), true)
  assert.equal(isFullBleedPath("/places"), true)
  assert.equal(isFullBleedPath("/drivers"), false)
})

test("shortEnvironmentLabel", () => {
  assert.equal(shortEnvironmentLabel("Local"), "LOCAL")
  assert.equal(shortEnvironmentLabel("Test site"), "TEST")
  assert.equal(shortEnvironmentLabel("Development"), "DEV")
})

test("environmentLabel", () => {
  assert.equal(environmentLabel("admin.moveapayao.com", false), null)
  assert.equal(environmentLabel("localhost", true), "Local")
  assert.equal(environmentLabel("app.localhost", false), "Local")
  assert.equal(environmentLabel("staging-admin.moveapayao.com", false), "Test site")
  assert.equal(environmentLabel("admin.staging.moveapayao.com", false), "Test site")
  assert.equal(environmentLabel("devices.moveapayao.com", false), null)
  assert.equal(environmentLabel("admin.moveapayao.com", true), "Development")
})

test("countLabel", () => {
  assert.equal(countLabel(undefined), null)
  assert.equal(countLabel(0), null)
  assert.equal(countLabel(-2), null)
  assert.equal(countLabel(3), "3")
  assert.equal(countLabel(120), "99+")
})

test("E-trike routes sits right after the /loops row in the network group", () => {
  const network = NAV_GROUPS.find((group) => group.id === "network")!
  const hrefs = network.items.map((item) => item.href)
  assert.equal(hrefs[hrefs.indexOf("/loops") + 1], "/etrike-routes")
  assert.equal(navLabelFor("/etrike-routes"), "E-trike routes")
})

test("Phone numbers is in Administration, the only row there for a municipal admin", () => {
  const admin = (role: string) => groupNav(navPathsFor(role)).find((group) => group.id === "admin")!.items.map((item) => item.label)
  assert.deepEqual(admin("admin"), ["Users", "Phone numbers", "Audit logs"])
  assert.deepEqual(admin("municipal_admin"), ["Phone numbers"])
  assert.equal(navLabelFor("/office-phone"), "Phone numbers")
})

test("Places comes after C-trike terminals, the only network row for a municipal admin", () => {
  const network = (role: string) => groupNav(navPathsFor(role)).find((group) => group.id === "network")!.items.map((item) => item.label)
  assert.deepEqual(network("admin"), ["E-jeep", "E-trike routes", "C-trike terminals", "Places", "Charging stations", "C-trike fare policy", "Subscriptions"])
  assert.deepEqual(network("municipal_admin"), ["Places"])
  assert.equal(navLabelFor("/places"), "Places")
})

test("the on-demand pages are labelled c-trike", () => {
  assert.equal(navLabelFor("/terminals"), "C-trike terminals")
  assert.equal(navLabelFor("/fare-policy"), "C-trike fare policy")
})
