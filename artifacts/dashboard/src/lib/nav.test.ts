import assert from "node:assert/strict"
import test from "node:test"
import { GIS_PATH, WELLNESS_PATH, canOpenPath, navPathsFor, type NavOptions } from "./admin-access"
import {
  countLabel,
  environmentLabel,
  shortEnvironmentLabel,
  isFullBleedPath,
  isItemActive,
  isNavActive,
  menuFor,
  menuWordFor,
  type NavItemDef,
} from "./nav"

const wellness: NavOptions = { canViewWellness: true, wellnessOn: true }
const menuOf = (role: string | undefined, options?: NavOptions) => menuFor(role, navPathsFor(role, options))
const everyEntry = ({ groups, more, help }: ReturnType<typeof menuFor>): NavItemDef[] => [
  ...groups.flatMap(({ items }) => items),
  ...more,
  ...(help ? [help] : []),
]
const words = (items: readonly NavItemDef[]) => items.map(({ label }) => label)
/** Each group as it stands in the menu: its heading, then its entries. */
const groupsOf = (menu: ReturnType<typeof menuFor>) => menu.groups.map(({ label, items }) => [label, ...words(items)])

const PROVINCE = [
  ["Every day", "Overview", "SOS", "Map", "Rides", "Reports from people", "People"],
  ["The service", "E-jeep", "E-trike routes", "C-trike terminals", "Places", "C-trike fare", "Office phone"],
  ["Numbers", "Statistics", "Files for DOST"],
]

test("the province: what the office needs often stands in front, the rest behind More", () => {
  const admin = menuOf("admin")
  assert.deepEqual(groupsOf(admin), PROVINCE)
  assert.deepEqual(words(admin.more), [
    "Trackers",
    "Account deletion",
    "App feedback",
    "Charging stations",
    "Subscriptions",
    "Environmental factors",
    "Audit logs",
  ])
  const superadmin = menuOf("superadmin")
  assert.deepEqual(groupsOf(superadmin), PROVINCE)
  assert.deepEqual(words(superadmin.more), [
    "Trackers",
    "Account deletion",
    "App feedback",
    "Charging stations",
    "Subscriptions",
    "Environmental factors",
    "Driver wellness",
    "Audit logs",
    "GIS intelligence",
  ])
})

test("a town admin: only the pages of the town, in the words of the town, and nothing behind More", () => {
  const town = menuOf("municipal_admin")
  assert.deepEqual(groupsOf(town), [
    ["Every day", "Overview", "SOS", "Map", "SOS history", "Drivers"],
    ["The service", "Places", "Office phone"],
    ["Numbers", "Files to download"],
  ])
  assert.deepEqual(town.more, [])
})

test("a developer has one page: one entry, no heading, no More, no Help", () => {
  const developer = menuOf("developer")
  assert.deepEqual(groupsOf(developer), [[null, "GIS intelligence"]])
  assert.deepEqual([developer.more, developer.help], [[], null])
})

test("nobody signed in: an empty menu", () => {
  assert.deepEqual(menuOf(undefined), { groups: [], more: [], help: null })
})

test("the new words lead to the pages that had other names before", () => {
  const address = Object.fromEntries(everyEntry(menuOf("superadmin")).map(({ label, href }) => [label, href]))
  const renamed = {
    SOS: "/sos",
    Map: "/fleet",
    Rides: "/trips",
    "Reports from people": "/incidents",
    People: "/drivers",
    "C-trike fare": "/fare-policy",
    "Office phone": "/office-phone",
    Statistics: "/analytics",
    "Files for DOST": "/reports",
  }
  for (const [word, page] of Object.entries(renamed)) assert.equal(address[word], page, word)
})

test("every page that an account may open is reached by exactly one entry, and no entry leads to a closed page", () => {
  const accounts: [string, NavOptions?][] = [
    ["admin"],
    ["admin", wellness],
    ["superadmin"],
    ["municipal_admin", wellness],
    ["developer"],
  ]
  for (const [role, options] of accounts) {
    const reached = everyEntry(menuOf(role, options)).flatMap(({ href, also = [] }) => [href, ...also])
    assert.deepEqual([...reached].sort(), navPathsFor(role, options).sort(), role)
    for (const page of reached) assert.ok(canOpenPath(role, page, options), `${role} ${page}`)
  }
})

test("Driver wellness stands behind More, and only for an account that may see it", () => {
  const has = (...account: Parameters<typeof menuOf>) => menuOf(...account).more.some(({ href }) => href === WELLNESS_PATH)
  assert.deepEqual([has("admin"), has("admin", wellness), has("superadmin")], [false, true, true])
  assert.equal(everyEntry(menuOf("municipal_admin", wellness)).some(({ href }) => href === WELLNESS_PATH), false)
})

test("Help comes last for the province and for a town, and only while its page may be opened", () => {
  for (const role of ["admin", "superadmin", "municipal_admin"]) {
    const menu = menuOf(role)
    assert.deepEqual([menu.help?.href, menu.help?.label], ["/help", "Help"], role)
    const closed = menuFor(role, navPathsFor(role).filter((page) => page !== "/help"))
    assert.deepEqual(closed, { ...menu, help: null }, role)
  }
})

test("People stands for the drivers, for one driver and for all accounts", () => {
  const people = (role: string) => everyEntry(menuOf(role)).find(({ href }) => href === "/drivers")!
  for (const page of ["/drivers", "/drivers/u-1", "/drivers?tab=applications", "/users"]) {
    assert.equal(isItemActive(page, people("admin")), true, page)
  }
  for (const page of ["/", "/users-old", "/fleet"]) assert.equal(isItemActive(page, people("admin")), false, page)
  assert.equal(isItemActive("/drivers/u-1", people("municipal_admin")), true)
  assert.equal(isItemActive("/users", people("municipal_admin")), false, "closed for a town, so Drivers is not the page it sees")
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

test("the word of a page is the one in the menu of this account, also on the pages below it", () => {
  const table: [page: string, province: string | null, town: string | null][] = [
    ["/", "Overview", "Overview"],
    ["/sos/7", "SOS", "SOS"],
    ["/incidents?status=open", "Reports from people", "SOS history"],
    ["/drivers/u-1", "People", "Drivers"],
    ["/reports", "Files for DOST", "Files to download"],
    ["/loops", "E-jeep", "E-jeep"],
    ["/loops/stops", "E-jeep", "E-jeep"],
    ["/audit-logs", "Audit logs", "Audit logs"],
    [GIS_PATH, "GIS intelligence", "GIS intelligence"],
    ["/help", "Help", "Help"],
    ["/shift-checks", null, null],
    ["/nope", null, null],
  ]
  for (const [page, province, town] of table) {
    assert.deepEqual([menuWordFor(page, "admin"), menuWordFor(page, "municipal_admin")], [province, town], page)
  }
  assert.equal(menuWordFor("/users", "admin"), "People")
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
