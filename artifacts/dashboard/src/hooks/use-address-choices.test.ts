import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement } from "react"
import "../test-support/render"
import { run } from "../test-support/mount"
import { Router } from "wouter"
import { memoryLocation } from "wouter/memory-location"
import { choicesIn, searchWith, useAddressChoices } from "./use-address-choices"

const REPORTS = { type: ["all", "sos", "flood"], status: ["all", "open", "resolved"] } as const

test("the address says what the page shows; without a word, or with an unknown one, it is the normal thing", () => {
  assert.deepEqual(choicesIn("", REPORTS), { type: "all", status: "all" })
  assert.deepEqual(choicesIn("status=open", REPORTS), { type: "all", status: "open" })
  assert.deepEqual(choicesIn("status=open&type=sos", REPORTS), { type: "sos", status: "open" })
  assert.deepEqual(choicesIn("status=closed&type=__proto__", REPORTS), { type: "all", status: "all" })
})

test("a choice changes only its own part of the address, and the normal thing leaves no word", () => {
  assert.equal(searchWith("find=%23410", REPORTS, { status: "open" }), "?find=%23410&status=open")
  assert.equal(searchWith("status=open&type=sos", REPORTS, { status: "all" }), "?type=sos")
  assert.equal(searchWith("status=open", REPORTS, { status: "all" }), "")
  // Both at once: the second one does not bring the first one back.
  assert.equal(searchWith("status=open&type=sos", REPORTS, { status: "all", type: "all" }), "")
  assert.equal(searchWith("status=open", REPORTS, {}), "?status=open")
})

test("choosing puts the new address in the place of the old one, so that Back leaves the page", async () => {
  const address = memoryLocation({ path: "/incidents?status=open", record: true })
  const view = await run(
    () => {
      const [chosen, choose] = useAddressChoices(REPORTS)
      return createElement("button", { onClick: () => choose({ status: "resolved", type: "sos" }) }, `${chosen.type} ${chosen.status}`)
    },
    (node) => createElement(Router, { hook: address.hook, searchHook: address.searchHook }, node),
  )
  const button = () => view.tree() as React.ReactElement<{ children: string; onClick: () => void }>
  assert.equal(button().props.children, "all open")
  await act(async () => button().props.onClick())
  assert.equal(button().props.children, "sos resolved")
  assert.deepEqual(address.history, ["/incidents?status=resolved&type=sos"])
  await view.end()
})
