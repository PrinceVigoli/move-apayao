import assert from "node:assert/strict"
import test from "node:test"
import { incidentsViewFor, incidentTypeFromSearch, reportCountText, reportStatus, statusQuestion, whoMayClose } from "./incidents-view"

const province = incidentsViewFor("admin", null)
const town = incidentsViewFor("municipal_admin", null)

test("a municipal admin's Incidents page is SOS only: type forced to sos, no type filter, no status controls", () => {
  // Whatever the URL or the filter state says, the page asks for SOS.
  for (const chosen of [null, "sos", "flood", "accident", "bogus"]) {
    const view = incidentsViewFor("municipal_admin", chosen)
    assert.equal(view.type, "sos", String(chosen))
    assert.equal(view.showTypeFilter, false, String(chosen))
    assert.equal(view.canChangeStatus, false, String(chosen))
  }
  assert.match(town.description, /registered in your town/)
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
  assert.equal(incidentTypeFromSearch("?type=sos"), "sos")
  assert.equal(incidentTypeFromSearch("type=flood"), "flood")
  for (const search of ["", "?type=nope", "?type=", "?type=toString"]) assert.equal(incidentTypeFromSearch(search), null, search)
})

test("an SOS is taken and closed: its row never says open, reviewing or resolved", () => {
  const sos = (status: "open" | "reviewing" | "resolved", cancelledByReporter = false) => reportStatus({ type: "sos", status, cancelledByReporter })
  assert.deepEqual(sos("open"), { label: "Nobody has taken it yet", tone: "danger" })
  assert.deepEqual(sos("reviewing"), { label: "Somebody takes care of it", tone: "warning" })
  assert.deepEqual(sos("resolved"), { label: "Closed", tone: "neutral" })
  assert.deepEqual(sos("resolved", true), { label: "The driver ended it", tone: "neutral" })
  assert.equal(reportStatus({ type: "flood", status: "resolved" }).label, "Resolved")
})

test("an SOS that is not closed says who may close it", () => {
  for (const status of ["open", "reviewing"] as const) {
    assert.equal(whoMayClose({ type: "sos", status }, province), "You can close it on its page.")
    assert.equal(whoMayClose({ type: "sos", status }, town), "Only the provincial office can close it.")
  }
  assert.equal(whoMayClose({ type: "sos", status: "resolved" }, town), null)
  assert.equal(whoMayClose({ type: "flood", status: "open" }, province), null)
})

test("closing a report and opening it again each ask first; only a chat report can have lost its messages", () => {
  const close = statusQuestion("flood", "resolved")
  assert.deepEqual([close.title, close.text], ["Close this report?", "It counts as resolved at once."])
  const chat = statusQuestion("chat_report", "reviewing")
  assert.deepEqual([chat.title, chat.text], ["Open this report again?", "Messages that were kept for this report may already be deleted."])
  const flood = statusQuestion("flood", "reviewing")
  assert.deepEqual([flood.title, flood.text], ["Open this report again?", null])
})

test("the line over the list counts what is not done yet, for SOS in the words of an SOS", () => {
  const rows = (...status: ("open" | "reviewing" | "resolved")[]) => status.map((s) => ({ status: s }))
  assert.equal(reportCountText(rows("open", "open", "reviewing", "resolved"), province), "2 open in the latest 4")
  assert.equal(reportCountText(rows("resolved"), province), "None open in the latest 1")
  assert.equal(reportCountText(rows("open", "reviewing", "resolved"), town), "2 still open in the latest 3")
  assert.equal(reportCountText(rows("resolved", "resolved"), town), "None still open in the latest 2")
  assert.equal(reportCountText([], province), null, "an empty list says so itself")
})
