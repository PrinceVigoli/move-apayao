import assert from "node:assert/strict"
import test from "node:test"
import {
  incidentsViewFor,
  isShown,
  reportCountText,
  reportStatus,
  showingText,
  statusQuestion,
  whoMayClose,
  type StatusChoice,
} from "./incidents-view"

const province = incidentsViewFor("admin", null)
const sosHistory = incidentsViewFor("admin", "sos")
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
  }
})

test("the page has the name of what it shows: the past SOS are no reports from people", () => {
  assert.deepEqual([province.title, incidentsViewFor("admin", "flood").title], ["Reports from people", "Reports from people"])
  assert.deepEqual([sosHistory.title, town.title], ["SOS history", "SOS history"])
  assert.equal(sosHistory.description, "Past and current SOS from all drivers.")
  assert.deepEqual([province.emptyText, sosHistory.emptyText, town.emptyText], ["No reports yet", "No SOS yet", "No SOS from your town yet"])
})

test("the list holds what is chosen, also when the answer holds more", () => {
  const rows = [
    { id: 1, type: "sos", status: "open" },
    { id: 2, type: "flood", status: "open" },
    { id: 3, type: "flood", status: "resolved" },
    { id: 4, type: "accident", status: "open" },
  ] as const
  const shown = (view: typeof province, status: StatusChoice) => rows.filter((row) => isShown(row, view, status)).map(({ id }) => id)
  assert.deepEqual(shown(province, "all"), [2, 3, 4])
  assert.deepEqual(shown(province, "open"), [2, 4])
  assert.deepEqual(shown(incidentsViewFor("admin", "flood"), "open"), [2])
  assert.deepEqual([shown(sosHistory, "all"), shown(town, "open"), shown(town, "resolved")], [[1], [1], []])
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
  assert.equal(reportCountText(rows("open", "open", "reviewing", "resolved"), province, "all"), "2 open in the latest 4")
  assert.equal(reportCountText(rows("resolved"), province, "all"), "None open in the latest 1")
  assert.equal(reportCountText(rows("open", "reviewing", "resolved"), town, "all"), "2 still open in the latest 3")
  assert.equal(reportCountText(rows("resolved", "resolved"), town, "all"), "None still open in the latest 2")
  assert.equal(reportCountText([], province, "all"), null, "an empty list says so itself")
})

test("with a status chosen the line only counts, for one, for several and for more than the page can hold", () => {
  const resolved = (count: number) => Array.from({ length: count }, () => ({ status: "resolved" as const }))
  assert.deepEqual([1, 3].map((count) => reportCountText(resolved(count), province, "resolved")), ["1 report", "3 reports"])
  assert.deepEqual([1, 2].map((count) => reportCountText(resolved(count), town, "resolved")), ["1 SOS", "2 SOS"])
  assert.equal(reportCountText(resolved(100), province, "resolved"), "The latest 100 reports")
})

test("the line under the list says which type is chosen and when there can be more, and does not repeat the number above it", () => {
  assert.deepEqual([showingText(1, 1, province), showingText(99, 99, province), showingText(3, 40, town)], [null, null, null])
  assert.equal(showingText(3, 3, incidentsViewFor("admin", "fleet_issue")), "Showing 3 reports of type vehicle problem.")
  assert.equal(
    showingText(100, 100, province),
    "Showing the latest 100 reports. There may be more. Choose a type to see older ones.",
  )
  assert.equal(
    showingText(100, 100, incidentsViewFor("admin", "flood")),
    "Showing the latest 100 reports of type flood.",
    "a type is chosen already",
  )
  // The status that a town chooses is looked for on the page only.
  assert.equal(showingText(3, 100, town), "Showing 3 of the latest 100 SOS.")
  assert.equal(showingText(0, 100, town), null)
})
