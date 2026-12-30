import { elementsIn } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, useState } from "react"
import { StatusSelect, type StatusSelectProps } from "./status-select"
import { Select, SelectTrigger } from "./ui/select"

async function control(t: TestContext, over: Partial<StatusSelectProps> = {}) {
  const chosen: string[] = []
  const about: StatusSelectProps = {
    ...{ id: "report-12-control", label: "Change status of flood #12", value: "open", saving: false },
    ...{ onChoose: (value: string) => void chosen.push(value), children: null },
    ...over,
  }
  let redraw = () => {}
  const view = await run(() => {
    const [drawn, setDrawn] = useState(0)
    redraw = () => setDrawn(drawn + 1)
    return StatusSelect(about)
  })
  t.after(() => view.end())
  const part = (type: unknown) =>
    elementsIn(view.tree()).find((el) => el.type === type)!.props as Record<string, unknown> & {
      onOpenChange: (open: boolean) => void
      onValueChange: (value: string) => void
    }
  return {
    chosen,
    /** The page says that it is saving, or that it has saved. */
    saving: (saving: boolean) => act(async () => (Object.assign(about, { saving }), redraw())),
    list: () => part(Select),
    button: () => part(SelectTrigger),
    press: (open: boolean) => act(async () => part(Select).onOpenChange(open)),
  }
}

test("a press opens the choices, and a chosen one is passed on", async (t) => {
  const { chosen, list, button, press } = await control(t)
  assert.deepEqual([list().open, list().value, button()["aria-label"]], [false, "open", "Change status of flood #12"])
  await press(true)
  assert.equal(list().open, true)
  list().onValueChange("reviewing")
  await press(false)
  assert.deepEqual([chosen, list().open], [["reviewing"], false])
})

test("while a choice is being saved nothing can be chosen, but the control keeps the keyboard", async (t) => {
  const { chosen, saving, list, button, press } = await control(t, { saving: true })
  assert.deepEqual([button().disabled, list().disabled, button()["aria-disabled"]], [undefined, undefined, true])
  await press(true)
  // A letter on the keyboard chooses without opening it.
  list().onValueChange("resolved")
  assert.deepEqual([list().open, chosen], [false, []])

  await saving(false)
  assert.deepEqual(
    [list().open, button()["aria-disabled"]],
    [false, undefined],
    "the press from before opens nothing now",
  )
  await press(true)
  assert.equal(list().open, true)
})
