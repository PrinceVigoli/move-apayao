import { elementsIn, textOf } from "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"
import type { IncidentReport } from "@workspace/api-client-react"
import type { ReportControlProps, ReportQuestionViewProps } from "./incident-status"

const report = (over: Partial<IncidentReport> = {}): IncidentReport => ({
  id: 12, reporterId: "r1", type: "flood", lat: 18.3, lon: 121.4, severity: "low", status: "open", createdAt: "2026-12-28T10:05:00.000Z", ...over,
})

type Handler = (value?: unknown) => void

async function control(over: Partial<ReportControlProps> = {}) {
  const { ReportControl } = await import("./incident-status")
  const calls: string[] = []
  const parts = elementsIn(
    ReportControl({ report: report(), canChange: true, saving: false, onReview: () => calls.push("review"), onAsk: (to) => calls.push(`ask ${to}`), ...over }),
  )
  return { parts, calls }
}

test("'Resolved' asks first, 'Reviewing' is done at once", async () => {
  const { parts, calls } = await control()
  const choose = parts.find((e) => e.props.onValueChange)!.props.onValueChange as Handler
  choose("resolved")
  assert.deepEqual(calls, ["ask resolved"])
  choose("reviewing")
  assert.deepEqual(calls, ["ask resolved", "review"])
})

test("a closed report has 'Open again', and that asks first too", async () => {
  const { parts, calls } = await control({ report: report({ status: "resolved" }) })
  const again = parts.find((e) => e.props.onClick)!
  assert.equal(textOf(again), "Open again")
  assert.equal(again.props["aria-label"], "Open again: flood #12", "a screen reader hears which one")
  ;(again.props.onClick as Handler)()
  assert.deepEqual(calls, ["ask reviewing"])
})

test("an SOS leads to its page, whatever its state; who may not change reports has no control", async () => {
  for (const status of ["open", "reviewing", "resolved"] as const) {
    const { parts } = await control({ report: report({ type: "sos", status }), canChange: false })
    const link = parts.find((e) => e.props.href)!
    assert.deepEqual([link.props.href, textOf(link)], ["/sos/12", "Open SOS"])
    assert.ok(!parts.some((e) => e.props.onValueChange || e.props.onClick), "and it can't be closed from here")
  }
  assert.deepEqual((await control({ canChange: false })).parts, [])
})

async function question(over: Partial<ReportQuestionViewProps> = {}) {
  const { ReportQuestionView } = await import("./incident-status")
  const calls: string[] = []
  const view = ReportQuestionView({
    question: { report: report({ type: "chat_report" }), to: "reviewing" },
    open: true,
    pending: false,
    onCancel: () => calls.push("cancel"),
    onConfirm: () => calls.push("confirm"),
    onCloseAutoFocus: () => {},
    ...over,
  })
  const parts = elementsIn(view)
  const buttons = parts.filter((e) => e.props.onClick)
  return { text: textOf(view), confirm: buttons.at(-1)!, dialog: parts[0]!, parts, calls }
}

test("the question says which report it is about and what can be gone", async () => {
  const { text, confirm, calls } = await question()
  assert.match(text, /Open this report again\?/)
  assert.match(text, /Chat report #12 · 28 Dec 2026, 6:05 PM/)
  assert.match(text, /Messages that were kept for this report may already be deleted\./)
  ;(confirm.props.onClick as Handler)()
  assert.deepEqual(calls, ["confirm"])
})

test("while the answer is on its way nothing can be pressed again and the question stays", async () => {
  const { confirm, dialog, parts, calls } = await question({ pending: true })
  assert.equal(confirm.props.disabled, true)
  assert.ok(parts.some((e) => textOf(e) === "Cancel" && e.props.disabled === true))
  ;(dialog.props.onOpenChange as Handler)(false)
  assert.deepEqual(calls, [])
})

test("a change that did not work says why, in the question itself", async () => {
  const { parts } = await question({ question: { report: report(), to: "resolved", error: "The server did not answer." } })
  assert.equal(textOf(parts.find((e) => e.props.role === "alert")!), "The server did not answer.")
})
