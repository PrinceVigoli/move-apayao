import "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Router } from "wouter"
import type { AttentionItem } from "./attention"

const row = (over: Partial<AttentionItem>): AttentionItem => ({
  id: "x", icon: "svg", label: "Open incidents", count: 0, detail: "Look at them", clearText: "No open incidents.", href: "/incidents", tone: "danger", ...over,
})

async function panel(...items: AttentionItem[]) {
  const { AttentionPanel } = await import("./attention")
  return renderToStaticMarkup(createElement(Router, { ssrPath: "/" }, createElement(AttentionPanel, { items })))
}

test("'All clear' stands there only when every number is there, is 0, and nobody is still at work on one", async () => {
  assert.match(await panel(row({ id: "a" }), row({ id: "b" })), /All clear/)
  for (const other of [row({ count: 1 }), row({ count: null }), row({ count: null, failed: true }), row({ busy: true })]) {
    assert.doesNotMatch(await panel(row({ id: "a" }), { ...other, id: "b" }), /All clear/)
  }
})

test("a number that could not be loaded is a dash with a reason, one that is still loading is neither", async () => {
  const failed = await panel(row({ count: null, failed: true }))
  assert.match(failed, />—</)
  assert.match(failed, /Could not be loaded\./)
  assert.doesNotMatch(failed, />0<|No open incidents/)
  const loading = await panel(row({ count: null }))
  assert.match(loading, /Loading…/)
  assert.doesNotMatch(loading, />—<|>0<|Could not be loaded/)
})

test("what waits comes first, then what somebody is at work on", async () => {
  const html = await panel(row({ id: "a", label: "Quiet" }), row({ id: "b", label: "At work", busy: true }), row({ id: "c", label: "Waiting", count: 2 }))
  const at = ["Waiting", "At work", "Quiet"].map((label) => html.indexOf(`>${label}<`))
  assert.deepEqual([...at].sort((a, b) => a - b), at)
})

test("the SOS line says what to do and who is at work, for one and for many", async () => {
  const { sosAttentionText } = await import("./attention")
  assert.equal(sosAttentionText(0, 0), "No SOS now.")
  assert.equal(sosAttentionText(0, 1), "1 SOS is being taken care of.")
  assert.equal(sosAttentionText(0, 2), "2 SOS are being taken care of.")
  assert.equal(sosAttentionText(1, 0), 'Open it and press "I take it".')
  assert.equal(sosAttentionText(3, 0), 'Open each one and press "I take it".')
  assert.equal(sosAttentionText(1, 1), 'Open it and press "I take it". 1 more SOS is being taken care of.')
  assert.equal(sosAttentionText(2, 3), 'Open each one and press "I take it". 3 more SOS are being taken care of.')
})
