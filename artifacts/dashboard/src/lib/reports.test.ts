import test from "node:test"
import assert from "node:assert/strict"
import {
  REPORTS,
  filenameFromDisposition,
  fallbackFilename,
  presetRange,
  reportErrorMessage,
  reportScopeLine,
  reportUrl,
  validateReportRange,
  visibleReports,
} from "./reports"
import { PROVINCIAL_PATHS, navPathsFor, canOpenPath } from "./admin-access"

// 2026-12-17 04:00 UTC is 12:00 on 17 Dec in Manila.
const NOW = new Date("2026-12-17T04:00:00Z")

test("presets are Manila calendar days", () => {
  assert.deepEqual(presetRange("this-month", NOW), { from: "2026-12-01", to: "2026-12-17" })
  assert.deepEqual(presetRange("last-month", NOW), { from: "2026-11-01", to: "2026-11-30" })
  assert.deepEqual(presetRange("last-7", NOW), { from: "2026-12-11", to: "2026-12-17" })
})

test("Manila date wins over the UTC date late in the evening", () => {
  // 20:00 UTC on the 31st is already 1 Jan in Manila.
  const late = new Date("2026-12-31T20:00:00Z")
  assert.deepEqual(presetRange("this-month", late), { from: "2027-01-01", to: "2027-01-01" })
  assert.deepEqual(presetRange("last-month", late), { from: "2026-12-01", to: "2026-12-31" })
})

test("last month crosses the year and leap February", () => {
  assert.deepEqual(presetRange("last-month", new Date("2027-01-10T04:00:00Z")), { from: "2026-12-01", to: "2026-12-31" })
  assert.deepEqual(presetRange("last-month", new Date("2028-03-05T04:00:00Z")), { from: "2028-02-01", to: "2028-02-29" })
})

test("validateReportRange accepts a good range and the 366-day limit", () => {
  assert.deepEqual(validateReportRange("2026-12-01", "2026-12-17", NOW), { ok: true, from: "2026-12-01", to: "2026-12-17" })
  assert.equal(validateReportRange("2026-12-17", "2026-12-17", NOW).ok, true)
  assert.equal(validateReportRange("2025-12-17", "2026-12-17", NOW).ok, true) // 366 days
  assert.equal(validateReportRange("2025-12-16", "2026-12-17", NOW).ok, false) // 367 days
})

test("validateReportRange explains each failure", () => {
  const msg = (f: string, t: string) => {
    const r = validateReportRange(f, t, NOW)
    return r.ok ? null : r.message
  }
  assert.match(msg("", "2026-12-01")!, /Pick a start and an end/)
  assert.match(msg("2026-02-31", "2026-03-01")!, /real dates/)
  assert.match(msg("2026-12-01", "2026-12-18")!, /future/)
  assert.match(msg("2026-12-10", "2026-12-01")!, /on or before/)
  assert.match(msg("2024-01-01", "2026-12-01")!, /at most 366/)
})

test("reportUrl builds the endpoint with encoded query", () => {
  assert.equal(
    reportUrl("ejeep-runs", "2026-12-01", "2026-12-17", "pdf"),
    "/api/admin/reports/ejeep-runs?from=2026-12-01&to=2026-12-17&format=pdf",
  )
  assert.equal(
    reportUrl("trips", "2026-12-01", "2026-12-17", "xlsx", "https://api.example.com/"),
    "https://api.example.com/api/admin/reports/trips?from=2026-12-01&to=2026-12-17&format=xlsx",
  )
})

test("filenameFromDisposition uses the server name, never a path", () => {
  const fb = "fallback.xlsx"
  assert.equal(
    filenameFromDisposition('attachment; filename="move-apayao-trips_2026-12-01_to_2026-12-17.xlsx"', fb),
    "move-apayao-trips_2026-12-01_to_2026-12-17.xlsx",
  )
  assert.equal(filenameFromDisposition("attachment; filename=report.pdf", fb), "report.pdf")
  assert.equal(filenameFromDisposition('attachment; filename="..\\..\\evil.exe"', fb), "evil.exe")
  assert.equal(filenameFromDisposition('attachment; filename="/etc/"', fb), fb)
  assert.equal(filenameFromDisposition(null, fb), fb)
  assert.equal(filenameFromDisposition("inline", fb), fb)
})

test("fallbackFilename matches the server's naming", () => {
  assert.equal(
    fallbackFilename("safety", "2026-12-01", "2026-12-17", "pdf"),
    "move-apayao-safety_2026-12-01_to_2026-12-17.pdf",
  )
})

test("reportErrorMessage shows the server's 400 text and fixed text otherwise", () => {
  assert.equal(reportErrorMessage(400, { error: "The range can be at most 366 days." }), "The range can be at most 366 days.")
  assert.match(reportErrorMessage(400, null), /can't be used/)
  assert.match(reportErrorMessage(429, { error: "Too many downloads. Wait a minute and try again." }), /Wait a minute/)
  assert.match(reportErrorMessage(429, undefined), /Wait a minute/)
  assert.match(reportErrorMessage(403, { error: "Forbidden" }), /can't download/)
  assert.equal(reportErrorMessage(403, { error: "WELLNESS_ACCESS_REQUIRED" }), "Your account no longer has wellness access.")
  assert.match(reportErrorMessage(401, {}), /Sign in/)
  assert.equal(reportErrorMessage(500, {}), "The file could not be made. Try again in a moment.")
  assert.match(reportErrorMessage(null, null), /Could not reach/)
})

test("a fault on the server: the person reads that the file could not be made, not 'Internal server error'", () => {
  assert.equal(reportErrorMessage(500, { error: "Internal server error" }), "The file could not be made. Try again in a moment.")
})

test("a report is what a person sent, so no download that failed is called one", () => {
  for (const status of [null, 400, 401, 403, 429, 500]) assert.doesNotMatch(reportErrorMessage(status, null), /report/i, `${status}`)
})

test("the report list matches the server's keys", () => {
  assert.deepEqual(
    REPORTS.map((r) => r.key),
    ["trips", "drivers", "ejeep-runs", "safety", "sustainability", "wellness-stats"],
  )
  for (const r of REPORTS) assert.ok(r.title && r.description)
})

const OTHER_KEYS = ["trips", "drivers", "ejeep-runs", "safety", "sustainability"]

test("visibleReports: wellness statistics only for superadmins and granted admins", () => {
  for (const user of [
    { role: "superadmin" },
    { role: "superadmin", canViewWellness: false },
    { role: "admin", canViewWellness: true },
  ]) {
    assert.deepEqual(visibleReports(user).map((r) => r.key), [...OTHER_KEYS, "wellness-stats"], JSON.stringify(user))
  }
  for (const user of [
    { role: "admin" },
    { role: "admin", canViewWellness: false },
    { role: "municipal_admin" },
    { role: "municipal_admin", canViewWellness: true },
    { role: "developer" },
    { role: "developer", canViewWellness: true },
  ]) {
    assert.deepEqual(visibleReports(user).map((r) => r.key), OTHER_KEYS, JSON.stringify(user))
  }
  assert.deepEqual(visibleReports(null).map((r) => r.key), OTHER_KEYS)
})

test("visibleReports leaves the other five cards as they are for everyone", () => {
  const others = REPORTS.filter((r) => r.key !== "wellness-stats")
  for (const user of [
    { role: "superadmin" },
    { role: "admin", canViewWellness: true },
    { role: "admin" },
    { role: "municipal_admin" },
  ]) {
    assert.deepEqual(
      visibleReports(user).filter((r) => r.key !== "wellness-stats"),
      others,
      JSON.stringify(user),
    )
  }
})

test("the safety card names every kind of rating its report lists", () => {
  assert.equal(
    REPORTS.find((r) => r.key === "safety")?.description,
    "Incidents, low ratings, complaints and comments, app feedback and tracker outages.",
  )
})

test("the wellness statistics card says what it is", () => {
  const card = REPORTS.find((r) => r.key === "wellness-stats")
  assert.equal(card?.title, "Wellness statistics (anonymous)")
  assert.equal(
    card?.description,
    "Monthly heart-rate statistics across E-jeep drivers, for DOST reporting. Whole, finished months only, so choose Last month or a custom range that covers one; groups with fewer than 3 drivers are hidden.",
  )
})

test("Reports follows Analytics in the provincial nav, and is in the municipal admin's nav (Task 35)", () => {
  for (const role of ["admin", "superadmin"]) {
    const nav = navPathsFor(role)
    assert.equal(nav[nav.indexOf("/analytics") + 1], "/reports", role)
    assert.equal(canOpenPath(role, "/reports"), true, role)
  }
  assert.ok((PROVINCIAL_PATHS as readonly string[]).includes("/reports"))
  assert.ok(navPathsFor("municipal_admin").includes("/reports"))
  assert.equal(canOpenPath("municipal_admin", "/reports"), true)
  for (const role of ["developer", "driver", null]) {
    assert.ok(!navPathsFor(role).includes("/reports"), String(role))
    assert.equal(canOpenPath(role, "/reports"), false, String(role))
  }
})

test("a municipal admin's fallback filename names the town, like the server's", () => {
  assert.equal(
    fallbackFilename("trips", "2026-12-01", "2026-12-17", "xlsx", "Luna"),
    "move-apayao-trips_luna_2026-12-01_to_2026-12-17.xlsx",
  )
  assert.equal(
    fallbackFilename("safety", "2026-12-01", "2026-12-17", "pdf", "Santa Marcela"),
    "move-apayao-safety_santa-marcela_2026-12-01_to_2026-12-17.pdf",
  )
  assert.equal(
    fallbackFilename("safety", "2026-12-01", "2026-12-17", "pdf", null),
    "move-apayao-safety_2026-12-01_to_2026-12-17.pdf",
  )
})

test("the scope line: a municipal admin's town, else the province", () => {
  assert.match(reportScopeLine({ role: "municipal_admin", municipality: "Luna" }), /^Municipality: Luna\. These files cover only drivers registered in Luna/)
  assert.match(reportScopeLine({ role: "municipal_admin", municipality: null }), /^Municipality: not set/)
  for (const user of [{ role: "admin" }, { role: "superadmin", municipality: "Luna" }, null, undefined]) {
    assert.equal(reportScopeLine(user), "All municipalities of Apayao (province-wide).", JSON.stringify(user))
  }
})
