import assert from "node:assert/strict"
import test from "node:test"
import { incidentsViewFor, incidentTypeFromSearch } from "./incidents-view"

const KNOWN = ["accident", "flood", "fleet_issue", "safety_report", "chat_report", "sos"]

test("a municipal admin's Incidents page is SOS only: type forced to sos, no type filter, no status controls", () => {
  // Whatever the URL or the filter state says, the page asks for SOS.
  for (const chosen of [null, "sos", "flood", "accident", "bogus"]) {
    const view = incidentsViewFor("municipal_admin", chosen)
    assert.equal(view.type, "sos", String(chosen))
    assert.equal(view.showTypeFilter, false, String(chosen))
    assert.equal(view.canChangeStatus, false, String(chosen))
  }
  assert.match(incidentsViewFor("municipal_admin", null).description, /your municipality/)
})

test("province keeps the full page: its chosen type, the type filter and status controls", () => {
  for (const role of ["admin", "superadmin"]) {
    assert.deepEqual(
      [incidentsViewFor(role, null).type, incidentsViewFor(role, "flood").type, incidentsViewFor(role, "sos").type],
      [null, "flood", "sos"],
      role,
    )
    const view = incidentsViewFor(role, null)
    assert.equal(view.showTypeFilter, true, role)
    assert.equal(view.canChangeStatus, true, role)
    assert.equal(view.title, "Incidents", role)
  }
})

test("the type in the URL is read only when it is a known type", () => {
  assert.equal(incidentTypeFromSearch("?type=sos", KNOWN), "sos")
  assert.equal(incidentTypeFromSearch("type=flood", KNOWN), "flood")
  assert.equal(incidentTypeFromSearch("", KNOWN), null)
  assert.equal(incidentTypeFromSearch("?type=nope", KNOWN), null)
  assert.equal(incidentTypeFromSearch("?type=", KNOWN), null)
})
