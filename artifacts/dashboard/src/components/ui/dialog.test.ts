import { elementsIn } from "../../test-support/render"
import { clickIsHeld } from "../../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import type { ReactNode, Ref } from "react"

test("while a window with a form fades out, a second press on “Save” does not save twice", async () => {
  const { DialogContent } = await import("./dialog")
  const { render } = DialogContent as unknown as { render: (props: object, ref: Ref<never>) => ReactNode }
  const box = elementsIn(render({ children: "Add a terminal" }, null)).find(
    (el) => el.props.onClickCapture !== undefined,
  )
  assert.ok(box, "the window looks at every click")
  assert.deepEqual(
    ["open", "closed"].map((state) => [state, clickIsHeld(box, state, 1), clickIsHeld(box, state, 0)]),
    [
      ["open", false, false],
      ["closed", true, true],
    ],
  )
})
