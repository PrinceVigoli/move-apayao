import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import {
  ETRIKE_ROUTES_PATH,
  GIS_PATH,
  MUNICIPAL_PATHS,
  PROVINCIAL_PATHS,
  WELLNESS_PATH,
  asksForWellnessSwitch,
  canManageWellness,
  canOpenPath,
  countApplications,
  hasWellnessAccess,
  wellnessAccessTarget,
  driverDetailId,
  driverDetailPath,
  homePathFor,
  isDashboardRole,
  isProvincialAdmin,
  loginPathFor,
  matchesMunicipality,
  returnPathAfterLogin,
  navPathsFor,
  normalisePath,
  PROFILE_RECHECK_MIN_GAP_MS,
  profileChanged,
  profileErrorEndsSession,
  roleLabel,
  shouldClearQueryCache,
  shouldRecheckProfile,
} from "./admin-access"

test("a deep link survives sign-in; only same-dashboard paths are followed", () => {
  assert.equal(loginPathFor("/sos/42"), "/login?next=%2Fsos%2F42")
  assert.equal(returnPathAfterLogin("?next=%2Fsos%2F42"), "/sos/42")
  assert.equal(returnPathAfterLogin(loginPathFor("/incidents?type=sos").split("?").slice(1).join("?")), "/incidents?type=sos")
  assert.equal(loginPathFor("/"), "/login")
  assert.equal(loginPathFor("/login"), "/login")
  assert.equal(returnPathAfterLogin(""), "/")
  for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", "/login", "sos/1"]) {
    assert.equal(returnPathAfterLogin(`next=${encodeURIComponent(bad)}`), "/", bad)
  }
})

const ALL_PATHS = [...PROVINCIAL_PATHS, GIS_PATH]

test("the menu of a town admin (owner rulings 2026-12-17: map, own-town SOS history; 2026-12-24: phone numbers; 2026-12-28: places; 2026-12-30: Overview and Help)", () => {
  // Was "no map"; the owner now allows their own town's map positions.
  assert.deepEqual(navPathsFor("municipal_admin"), ["/", "/drivers", "/fleet", "/incidents", "/sos", "/reports", "/places", "/office-phone", "/help"])
  assert.ok(navPathsFor("municipal_admin").includes("/fleet"))
  // "Yes, own town": the page shows only their town's SOS history.
  assert.ok(navPathsFor("municipal_admin").includes("/incidents"))
  // Same order as the provincial nav.
  const provincial = navPathsFor("admin")
  const municipal = navPathsFor("municipal_admin")
  assert.deepEqual([...municipal].sort((a, b) => provincial.indexOf(a) - provincial.indexOf(b)), municipal)
})

test("route gating: App.tsx mounts the pages of a town in the municipal admin's Switch; none of them loads a provincial-only feed", () => {
  const here = new URL(".", import.meta.url)
  const app = readFileSync(new URL("../App.tsx", here), "utf8")
  const start = app.indexOf("if (user?.role === 'municipal_admin')")
  assert.ok(start > 0, "municipal branch found")
  const municipalSwitch = app.slice(start, app.indexOf("</Switch>", start))
  // Every municipal nav path has its Route (the rest fall to NotAvailable).
  for (const path of MUNICIPAL_PATHS) {
    assert.ok(municipalSwitch.includes(`<Route path="${path}" `), `municipal Route for ${path}`)
  }
  assert.ok(municipalSwitch.includes('<Route path="/fleet" component={FleetMap} />'))
  // The Overview of the province asks for numbers that the server gives to no town.
  assert.ok(municipalSwitch.includes('<Route path="/" component={TownOverview} />'))
  assert.ok(!municipalSwitch.includes("{Overview}"))
  for (const provincialOnly of ["/trackers", "/loops", "/loops/stops", "/etrike-routes", "/trips", "/terminals"]) {
    assert.ok(!municipalSwitch.includes(`<Route path="${provincialOnly}"`), provincialOnly)
  }
  // The provincial Switch: the first <Switch> after the municipal block's </Switch>, up to its own </Switch>.
  const provincialStart = app.indexOf("<Switch>", app.indexOf("</Switch>", start))
  assert.ok(provincialStart > 0, "provincial Switch found")
  const provincialSwitch = app.slice(provincialStart, app.indexOf("</Switch>", provincialStart))
  assert.ok(provincialSwitch.includes('<Route path="/etrike-routes" component={EtrikeRoutes} />'))
  assert.ok(provincialSwitch.includes('<Route path="/loops/stops" component={LoopsStops} />'))
  // The fleet page reads only the scoped live feed (no trackers, loops or trips hooks).
  const page = readFileSync(new URL("../pages/fleet-map.tsx", here), "utf8")
  assert.match(page, /useLiveDrivers\(/)
  assert.match(page, /fleetFilterCounts\(/)
  for (const hook of [/useAdmin\w*Etrike/, /\/api\/admin\/etrike/, /useListTrackers/, /useListTrackerAlerts/, /useListFleetVehicles/, /useListLoops/, /useListTrips/, /\/api\/loops/, /\/api\/admin\/trackers/]) {
    assert.doesNotMatch(page, hook)
  }
})

test("E-trike routes: provincial admins only", () => {
  assert.equal(ETRIKE_ROUTES_PATH, "/etrike-routes")
  for (const role of ["admin", "superadmin"]) assert.equal(canOpenPath(role, ETRIKE_ROUTES_PATH), true, role)
  for (const role of ["municipal_admin", "developer", "driver", null]) {
    assert.equal(canOpenPath(role, ETRIKE_ROUTES_PATH), false, String(role))
  }
  assert.ok(!navPathsFor("municipal_admin").includes("/etrike-routes"))
  const nav = navPathsFor("admin")
  assert.equal(nav[nav.indexOf("/loops") + 1], "/etrike-routes")
})

test("the stops of the e-jeep have a page of their own: provincial admins only, as the page of its trips", () => {
  for (const path of ["/loops", "/loops/stops"]) {
    for (const role of ["admin", "superadmin"]) assert.equal(canOpenPath(role, path), true, `${role} ${path}`)
    for (const role of ["municipal_admin", "developer", "driver", null]) assert.equal(canOpenPath(role, path), false, `${role} ${path}`)
  }
  // It is no entry of the menu: the page E-jeep leads there.
  assert.ok(!navPathsFor("superadmin", { canViewWellness: true, wellnessOn: true }).includes("/loops/stops"))
})

test("allow matrix: the fleet map route per role", () => {
  for (const role of ["admin", "superadmin", "municipal_admin"]) {
    assert.equal(canOpenPath(role, "/fleet"), true, role)
    assert.equal(canOpenPath(role, "/fleet/"), true, role)
    assert.equal(canOpenPath(role, "/fleet?status=available"), true, role)
  }
  for (const role of ["developer", "driver", "passenger", "driver_applicant", null, undefined]) {
    assert.equal(canOpenPath(role, "/fleet"), false, String(role))
    assert.ok(!navPathsFor(role).includes("/fleet"), String(role))
  }
  // Sub-paths are not pages: "Not available" for a municipal admin.
  assert.equal(canOpenPath("municipal_admin", "/fleet/abc"), false)
  // The provincial-only map data pages stay closed to them.
  for (const path of ["/trackers", "/loops", "/trips", "/terminals", "/charging-stations"]) {
    assert.equal(canOpenPath("municipal_admin", path), false, path)
  }
})

test("SOS sits right after Incidents in the provincial nav; never for a developer", () => {
  const nav = navPathsFor("admin")
  assert.equal(nav[nav.indexOf("/incidents") + 1], "/sos")
  assert.ok(navPathsFor("superadmin").includes("/sos"))
  assert.ok(!navPathsFor("developer").includes("/sos"))
})

test("allow matrix: SOS list and SOS detail per role", () => {
  for (const role of ["admin", "superadmin", "municipal_admin"]) {
    assert.equal(canOpenPath(role, "/sos"), true, role)
    assert.equal(canOpenPath(role, "/sos/12"), true, role)
    assert.equal(canOpenPath(role, "/sos/12/?from=banner"), true, role)
  }
  for (const role of ["developer", "driver", "passenger", null]) {
    assert.equal(canOpenPath(role, "/sos"), false, String(role))
    assert.equal(canOpenPath(role, "/sos/12"), false, String(role))
  }
  // A municipal admin gets "Not available" (never Not Found) for a malformed SOS path.
  assert.equal(canOpenPath("municipal_admin", "/sos/abc"), false)
  assert.equal(canOpenPath("municipal_admin", "/sos/12/trail"), false)
  // A municipal admin may open the incident list (their own town's SOS only; the server filters it).
  assert.equal(canOpenPath("municipal_admin", "/incidents"), true)
  assert.equal(canOpenPath("municipal_admin", "/incidents?type=sos"), true)
  assert.equal(canOpenPath("municipal_admin", "/incidents/"), true)
  assert.equal(canOpenPath("municipal_admin", "/incidents/5"), false)
  assert.equal(canOpenPath("developer", "/incidents"), false)
})

test("Shift checks is in nobody's menu, and its page still opens by its address", () => {
  for (const role of ["admin", "superadmin", "municipal_admin", "developer"]) {
    assert.ok(!navPathsFor(role, { canViewWellness: true, wellnessOn: true }).includes("/shift-checks"), role)
  }
  for (const role of ["admin", "superadmin", "municipal_admin"]) assert.equal(canOpenPath(role, "/shift-checks"), true, role)
})

test("allow matrix: a municipal admin may open only Overview, Drivers, Shift checks, Map, SOS history, SOS, Files, Places, Office phone, Help and their details", () => {
  for (const path of ALL_PATHS) {
    assert.equal(
      canOpenPath("municipal_admin", path),
      path === "/" ||
        path === "/drivers" ||
        path === "/shift-checks" ||
        path === "/fleet" ||
        path === "/incidents" ||
        path === "/sos" ||
        path === "/reports" ||
        path === "/places" ||
        path === "/office-phone" ||
        path === "/help",
      path,
    )
  }
  assert.equal(canOpenPath("municipal_admin", "/shift-checks/"), true)
  assert.equal(canOpenPath("municipal_admin", "/shift-checks/x"), false)
  assert.equal(canOpenPath("developer", "/shift-checks"), false)
  assert.equal(canOpenPath("driver", "/shift-checks"), false)
  assert.equal(canOpenPath("municipal_admin", "/drivers/abc-123"), true)
  assert.equal(canOpenPath("municipal_admin", "/drivers/"), true)
  assert.equal(canOpenPath("municipal_admin", "/drivers?tab=applications"), true)
  assert.equal(canOpenPath("municipal_admin", "/drivers/abc/trips"), false)
  assert.equal(canOpenPath("municipal_admin", "/terminals"), false)
  assert.equal(canOpenPath("municipal_admin", "/reports"), true)
  assert.equal(canOpenPath("municipal_admin", "/reports/trips"), false)
  assert.equal(canOpenPath("municipal_admin", "/analytics"), false)
  assert.equal(canOpenPath("municipal_admin", "/environment"), false)
  assert.equal(canOpenPath("municipal_admin", "/no-such-page"), false)
})

test("office phone: provincial and municipal admins, never a developer or anybody else", () => {
  for (const role of ["admin", "superadmin", "municipal_admin"]) {
    assert.ok(navPathsFor(role).includes("/office-phone"), role)
    assert.equal(canOpenPath(role, "/office-phone"), true, role)
  }
  for (const role of ["developer", "driver", "passenger", null]) {
    assert.ok(!navPathsFor(role).includes("/office-phone"), String(role))
    assert.equal(canOpenPath(role, "/office-phone"), false, String(role))
  }
  assert.equal(canOpenPath("municipal_admin", "/office-phone/Pudtol"), false)
  const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8")
  assert.equal(app.split('<Route path="/office-phone" component={OfficePhone} />').length, 3, "in the provincial and the municipal Switch")
})

test("places: provincial and municipal admins, never a developer or anybody else", () => {
  for (const role of ["admin", "superadmin", "municipal_admin"]) {
    assert.ok(navPathsFor(role).includes("/places"), role)
    assert.equal(canOpenPath(role, "/places"), true, role)
  }
  for (const role of ["developer", "driver", "passenger", null]) {
    assert.ok(!navPathsFor(role).includes("/places"), String(role))
    assert.equal(canOpenPath(role, "/places"), false, String(role))
  }
  assert.equal(canOpenPath("municipal_admin", "/places/12"), false)
  const provincial = navPathsFor("admin")
  assert.equal(provincial[provincial.indexOf("/terminals") + 1], "/places")
  const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8")
  assert.equal(app.split('<Route path="/places" component={Places} />').length, 3, "in the provincial and the municipal Switch")
})

test("help: provincial and municipal admins, never a developer or anybody else, and it opens without loading a file", () => {
  for (const role of ["admin", "superadmin", "municipal_admin"]) {
    assert.ok(navPathsFor(role).includes("/help"), role)
    assert.equal(canOpenPath(role, "/help"), true, role)
  }
  for (const role of ["developer", "driver", "passenger", null]) {
    assert.ok(!navPathsFor(role).includes("/help"), String(role))
    assert.equal(canOpenPath(role, "/help"), false, String(role))
  }
  assert.equal(canOpenPath("municipal_admin", "/help/sos"), false)
  const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8")
  assert.equal(app.split('<Route path="/help" component={Help} />').length, 3, "in the provincial and the municipal Switch")
  // What to do when an SOS comes must stand there on a broken line too, like the pages of the SOS.
  assert.match(app, /^import Help from '@\/pages\/help';/m)
})

test("the sign-in page needs no file of its own: after an update that file would be gone, and nobody could sign in again", () => {
  const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8")
  assert.match(app, /^import Login from '@\/pages\/login';/m)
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

test("nav lists every page but Shift checks for provincial roles, GIS only for superadmin and developer", () => {
  const listed = PROVINCIAL_PATHS.filter((path) => path !== "/shift-checks")
  assert.deepEqual(navPathsFor("admin"), listed)
  // A superadmin also sees Driver wellness, right after Drivers (it is not in PROVINCIAL_PATHS).
  const withWellness: string[] = [...listed]
  withWellness.splice(withWellness.indexOf("/drivers") + 1, 0, WELLNESS_PATH)
  assert.deepEqual(navPathsFor("superadmin"), [...withWellness, GIS_PATH])
  assert.deepEqual(navPathsFor("developer"), [GIS_PATH])
  // Every nav entry a role sees is also a path it may open.
  for (const role of ["admin", "superadmin", "developer", "municipal_admin"]) {
    for (const path of navPathsFor(role)) assert.ok(canOpenPath(role, path), `${role} ${path}`)
  }
})

test("wellness access: superadmin always, admin only with the grant, nobody else", () => {
  assert.equal(hasWellnessAccess({ role: "superadmin" }), true)
  assert.equal(hasWellnessAccess({ role: "superadmin", canViewWellness: false }), true)
  assert.equal(hasWellnessAccess({ role: "admin", canViewWellness: true }), true)
  assert.equal(hasWellnessAccess({ role: "admin", canViewWellness: false }), false)
  assert.equal(hasWellnessAccess({ role: "admin" }), false)
  assert.equal(hasWellnessAccess({ role: "admin", canViewWellness: null }), false)
  // The flag never widens any other role.
  for (const role of ["municipal_admin", "developer", "driver", "passenger", "driver_applicant", null, undefined]) {
    assert.equal(hasWellnessAccess({ role, canViewWellness: true }), false, String(role))
  }
  assert.equal(hasWellnessAccess(null), false)
  assert.equal(hasWellnessAccess(undefined), false)
})

test("allow matrix: /wellness per role and grant", () => {
  assert.equal(canOpenPath("superadmin", WELLNESS_PATH), true)
  assert.equal(canOpenPath("superadmin", "/wellness/?x=1"), true)
  assert.equal(canOpenPath("admin", WELLNESS_PATH), false, "no grant (and no options) means no page")
  assert.equal(canOpenPath("admin", WELLNESS_PATH, { canViewWellness: false }), false)
  assert.equal(canOpenPath("admin", WELLNESS_PATH, { canViewWellness: true }), true)
  assert.equal(canOpenPath("admin", "/wellness/", { canViewWellness: true }), true)
  for (const role of ["municipal_admin", "developer", "driver", "passenger", null]) {
    assert.equal(canOpenPath(role, WELLNESS_PATH, { canViewWellness: true }), false, String(role))
  }
  // Sub-paths are not pages; an admin with the grant still gets Not Found rules, not a wellness page.
  assert.equal(canOpenPath("municipal_admin", "/wellness/x", { canViewWellness: true }), false)
})

test("nav: Driver wellness appears right after Drivers, only with access and only while the function is on", () => {
  assert.ok(!navPathsFor("admin").includes(WELLNESS_PATH))
  assert.ok(!navPathsFor("admin", { canViewWellness: false, wellnessOn: true }).includes(WELLNESS_PATH))
  const granted = navPathsFor("admin", { canViewWellness: true, wellnessOn: true })
  assert.equal(granted[granted.indexOf("/drivers") + 1], WELLNESS_PATH)
  assert.equal(granted.length, navPathsFor("admin").length + 1)
  // Off, or not known: no entry, but the page still opens by its address.
  for (const wellnessOn of [false, undefined, null]) {
    assert.ok(!navPathsFor("admin", { canViewWellness: true, wellnessOn }).includes(WELLNESS_PATH), String(wellnessOn))
  }
  assert.equal(canOpenPath("admin", WELLNESS_PATH, { canViewWellness: true, wellnessOn: false }), true)
  for (const role of ["municipal_admin", "developer"]) {
    assert.deepEqual(navPathsFor(role, { canViewWellness: true, wellnessOn: true }), navPathsFor(role), role)
  }
  // Every nav entry is also openable with the same options.
  for (const [role, canViewWellness] of [["admin", true], ["admin", false], ["superadmin", false]] as const) {
    for (const path of navPathsFor(role, { canViewWellness, wellnessOn: true })) {
      assert.ok(canOpenPath(role, path, { canViewWellness }), `${role} ${path}`)
    }
  }
})

test("nav: a superadmin keeps Driver wellness while it is off, because the switch is on that page", () => {
  for (const wellnessOn of [true, false, undefined]) {
    const nav = navPathsFor("superadmin", { wellnessOn })
    assert.equal(nav[nav.indexOf("/drivers") + 1], WELLNESS_PATH, String(wellnessOn))
    assert.equal(nav[nav.length - 1], GIS_PATH)
  }
})

test("only an admin with the wellness right needs the switch for the menu; nobody else asks the server for it", () => {
  assert.equal(asksForWellnessSwitch({ role: "admin", canViewWellness: true }), true)
  assert.equal(asksForWellnessSwitch({ role: "admin", canViewWellness: false }), false)
  assert.equal(asksForWellnessSwitch({ role: "admin" }), false)
  for (const role of ["superadmin", "municipal_admin", "developer", "driver", null]) {
    assert.equal(asksForWellnessSwitch({ role, canViewWellness: true }), false, String(role))
  }
  assert.equal(asksForWellnessSwitch(null), false)
})

test("only a superadmin manages wellness; the toggle applies to admin and superadmin rows only", () => {
  assert.equal(canManageWellness("superadmin"), true)
  for (const role of ["admin", "municipal_admin", "developer", "driver", null, undefined]) {
    assert.equal(canManageWellness(role), false, String(role))
  }
  assert.equal(wellnessAccessTarget("admin"), "toggle")
  assert.equal(wellnessAccessTarget("superadmin"), "always")
  for (const role of ["municipal_admin", "developer", "driver", "passenger", null, undefined]) {
    assert.equal(wellnessAccessTarget(role), "none", String(role))
  }
})

test("a granted or revoked wellness access clears the query cache", () => {
  const a = { id: "u1", role: "admin", municipality: null }
  assert.equal(shouldClearQueryCache(a, { ...a, canViewWellness: true }), true, "granted")
  assert.equal(shouldClearQueryCache({ ...a, canViewWellness: true }, a), true, "revoked")
  assert.equal(shouldClearQueryCache({ ...a, canViewWellness: true }, { ...a, canViewWellness: true }), false)
  assert.equal(shouldClearQueryCache(a, { ...a, canViewWellness: false }), false, "missing equals false")
})

test("home path per role", () => {
  assert.equal(homePathFor("municipal_admin"), "/")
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

test("application counts follow the municipality filter", () => {
  const apps = [
    { approvalStatus: "pending" as const, municipality: "Luna" },
    { approvalStatus: "pending" as const, municipality: "Pudtol" },
    { approvalStatus: "approved" as const, municipality: "Luna" },
    { approvalStatus: "revoked" as const, municipality: null },
    { approvalStatus: "rejected" as const },
  ]
  assert.deepEqual(countApplications(apps, "all"), { pending: 2, approved: 1, rejected: 1, revoked: 1 })
  assert.deepEqual(countApplications(apps, "Luna"), { pending: 1, approved: 1, rejected: 0, revoked: 0 })
  assert.deepEqual(countApplications(apps, "none"), { pending: 0, approved: 0, rejected: 1, revoked: 1 })
  assert.deepEqual(countApplications([], "all"), { pending: 0, approved: 0, rejected: 0, revoked: 0 })
})

test("query cache is cleared whenever the identity or scope changes", () => {
  const a = { id: "u1", role: "admin", municipality: null }
  assert.equal(shouldClearQueryCache(a, null), true, "sign-out")
  assert.equal(shouldClearQueryCache(null, a), true, "sign-in")
  assert.equal(shouldClearQueryCache(undefined, undefined), true)
  assert.equal(shouldClearQueryCache(a, { ...a }), false, "same account, same scope")
  assert.equal(shouldClearQueryCache(a, { id: "u1", role: "admin" }), false, "missing municipality equals null")
  assert.equal(shouldClearQueryCache(a, { ...a, id: "u2" }), true, "different account")
  assert.equal(shouldClearQueryCache(a, { ...a, role: "municipal_admin", municipality: "Luna" }), true, "demoted")
  const luna = { id: "u3", role: "municipal_admin", municipality: "Luna" }
  assert.equal(shouldClearQueryCache(luna, { ...luna, municipality: "Pudtol" }), true, "moved town")
})

test("the in-session profile re-check runs at most once a minute", () => {
  assert.equal(PROFILE_RECHECK_MIN_GAP_MS, 60_000)
  const t = 1_800_000_000_000
  assert.equal(shouldRecheckProfile(0, t), true, "never read")
  assert.equal(shouldRecheckProfile(t, t), false, "just read")
  assert.equal(shouldRecheckProfile(t, t + 59_999), false, "one ms short")
  assert.equal(shouldRecheckProfile(t, t + 60_000), true, "exactly a minute")
  assert.equal(shouldRecheckProfile(t, t + 5_000, 5_000), true, "custom gap")
  assert.equal(shouldRecheckProfile(t, t + 4_999, 5_000), false)
})

test("a re-read profile counts as changed only when something shown or gated on differs", () => {
  const a = { id: "u1", email: "a@x.ph", fullName: "Ana", role: "admin", municipality: null, canViewWellness: false }
  assert.equal(profileChanged(a, { ...a }), false, "same data, no update")
  assert.equal(profileChanged(a, { ...a, municipality: undefined, canViewWellness: undefined }), false, "missing equals null/false")
  assert.equal(profileChanged(a, { ...a, canViewWellness: true }), true, "granted")
  assert.equal(profileChanged({ ...a, canViewWellness: true }, a), true, "revoked")
  assert.equal(profileChanged(a, { ...a, role: "superadmin" }), true, "role")
  assert.equal(profileChanged(a, { ...a, role: "municipal_admin", municipality: "Luna" }), true, "town")
  assert.equal(profileChanged(a, { ...a, id: "u2" }), true, "account")
  assert.equal(profileChanged(a, { ...a, fullName: "Ana Cruz" }), true, "name")
  assert.equal(profileChanged(a, { ...a, fullName: undefined }), true, "name removed")
  assert.equal(profileChanged({ ...a, fullName: null }, { ...a, fullName: undefined }), false)
  assert.equal(profileChanged(a, { ...a, email: "ana@x.ph" }), true, "email")
  assert.equal(profileChanged(null, undefined), false)
  assert.equal(profileChanged(a, null), true)
  assert.equal(profileChanged(null, a), true)
})

test("a 401 or 404 from the profile call ends the session; other errors don't", () => {
  assert.equal(profileErrorEndsSession({ status: 401 }), true)
  assert.equal(profileErrorEndsSession({ status: 404 }), true)
  assert.equal(profileErrorEndsSession({ status: 500 }), false)
  assert.equal(profileErrorEndsSession({ status: 403 }), false)
  assert.equal(profileErrorEndsSession(new TypeError("Failed to fetch")), false)
  assert.equal(profileErrorEndsSession(null), false)
})

test("role helpers", () => {
  assert.ok(isDashboardRole("municipal_admin"))
  assert.ok(!isDashboardRole("driver"))
  assert.ok(isProvincialAdmin("admin"))
  assert.ok(isProvincialAdmin("superadmin"))
  assert.ok(!isProvincialAdmin("municipal_admin"))
  assert.ok(!isProvincialAdmin("developer"))
})
