import assert from "node:assert/strict"
import test from "node:test"
import type { ReactElement } from "react"
import { textOf } from "../test-support/render"
import { NewButton } from "./new-button"

const button = (waits: boolean, onClick: () => void) =>
  NewButton({ waits, onClick, children: "New subscription" }) as ReactElement<{ disabled?: boolean; "aria-disabled"?: boolean; onClick: (event: unknown) => void }>

test("the button for a new one waits until the list was read again, and can take the keyboard focus meanwhile", (t) => {
  const pressed = t.mock.fn()
  const waiting = button(true, pressed)
  assert.equal(textOf(waiting).trim(), "Reading the list again…")
  // The window that closes gives the focus back to it: a button that is switched off can't take it.
  assert.deepEqual([waiting.props["aria-disabled"], waiting.props.disabled], [true, undefined])
  waiting.props.onClick({})
  assert.equal(pressed.mock.callCount(), 0)

  const ready = button(false, pressed)
  assert.deepEqual([textOf(ready).trim(), ready.props["aria-disabled"]], ["New subscription", undefined])
  ready.props.onClick({})
  assert.equal(pressed.mock.callCount(), 1)
})
