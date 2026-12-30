import { elementsIn } from "../../test-support/render"
import { clickIsHeld, pressOn, run, tab } from "../../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import type { ReactElement, ReactNode, Ref } from "react"

type Drawn = { type: { render: (props: object, ref: Ref<never>) => ReactNode }; props: object }
const drawn = ({ type, props }: Drawn) => type.render(props, null)

/** A press somewhere on the page, before the window is there. */
const pressPage = (clientX: number, clientY: number) =>
  tab.dispatchEvent(Object.assign(new Event("pointerdown"), { clientX, clientY }))

/** The window as it opens: what stands in it takes the presses. */
async function open(t: TestContext) {
  const { AlertDialogContent, AlertDialogOverlay } = await import("./alert-dialog")
  const parts = elementsIn(drawn({ type: AlertDialogContent, props: { children: "Approve this driver?" } } as never))
  const inside = parts.find((el) => el.props.children === "Approve this driver?" && el.type !== AlertDialogOverlay)!
  const content = await run(() => drawn(inside as unknown as Drawn))
  t.after(content.end)
  return content.tree() as ReactElement<object>
}

test("a double tap that opens a question does not answer it: on a phone the button comes up under the finger", async (t) => {
  await import("./alert-dialog")
  pressPage(74, 444)
  const box = await open(t)
  const now = performance.now()
  assert.equal(pressOn(box, 76, 441, now + 200), true, "the second half of the double tap")
  assert.equal(pressOn(box, 76, 441, now + 900), false, "a press of its own")
})

test("while an answered question fades out, a press or the Enter key does not answer it once more", async (t) => {
  const box = await open(t)
  assert.deepEqual(
    ["open", "closed"].map((state) => [state, clickIsHeld(box, state, 1), clickIsHeld(box, state, 0)]),
    [
      ["open", false, false],
      ["closed", true, true],
    ],
  )
})

test("whoever is quick can answer a question at once: another place is another press", async (t) => {
  await import("./alert-dialog")
  pressPage(74, 444)
  const box = await open(t)
  assert.equal(pressOn(box, 195, 500, performance.now() + 200), false)
})
