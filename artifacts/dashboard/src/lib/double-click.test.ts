import assert from "node:assert/strict"
import test from "node:test"
import type { MouseEvent, PointerEvent } from "react"
import { doubleClickGuard } from "./double-click"

/** A press at a spot and time, and the click it ends with. Says which of the two were stopped. */
function press(guard: ReturnType<typeof doubleClickGuard>, at: number, x: number, y: number, clickAt: number | null = at + 60) {
  const stopped: string[] = []
  const event = (type: string, timeStamp: number, detail: number) => ({
    timeStamp, detail, clientX: x, clientY: y,
    preventDefault: () => stopped.push(type), stopPropagation: () => {},
  })
  guard.onPointerDownCapture(event("press", at, 0) as unknown as PointerEvent)
  if (clickAt) guard.onClickCapture(event("click", clickAt, 1) as unknown as MouseEvent)
  return stopped.join()
}
const switchAt = (guard: ReturnType<typeof doubleClickGuard>, at: number) => {
  const now = performance.now
  performance.now = () => at
  try { guard.switched() } finally { performance.now = now }
}

test("the second half of a double click does nothing once the first changed the screen", () => {
  const guard = doubleClickGuard()
  assert.equal(press(guard, 10_000, 300, 200), "")
  switchAt(guard, 10_080)
  assert.equal(press(guard, 10_250, 303, 199), "press,click")
  assert.equal(press(guard, 10_640, 300, 200, 11_400), "press,click", "held down until later: the end of the same press")
  assert.equal(press(guard, 10_900, 300, 200), "", "that is a click of its own")
})

test("a slow computer: pressed before the new screen was there", () => {
  const guard = doubleClickGuard()
  press(guard, 10_000, 300, 200)
  switchAt(guard, 10_700)
  assert.equal(press(guard, 10_200, 300, 200, 10_290), "press,click")
})

test("a quick press somewhere else is meant, also when it ends with a click much later", () => {
  const guard = doubleClickGuard()
  press(guard, 10_000, 300, 200)
  switchAt(guard, 10_080)
  assert.equal(press(guard, 10_300, 300, 260), "")
  assert.equal(press(guard, 10_350, 520, 430, 11_100), "")
})

test("Enter and Space click without a press, right after a stopped one too", () => {
  const guard = doubleClickGuard()
  press(guard, 10_000, 300, 200)
  switchAt(guard, 10_080)
  press(guard, 10_200, 300, 200)
  let stopped = false
  guard.onClickCapture({ timeStamp: 10_400, detail: 0, preventDefault: () => { stopped = true }, stopPropagation() {} } as unknown as MouseEvent)
  assert.equal(stopped, false)
})

test("without a change of the screen every double click counts", () => {
  const guard = doubleClickGuard()
  press(guard, 10_000, 300, 200)
  assert.equal(press(guard, 10_150, 300, 200), "")
})

test("a finger that is down while the screen changes does not press what came up under it", () => {
  const guard = doubleClickGuard()
  const lift = (at: number) => {
    let stopped = false
    guard.onClickCapture({ timeStamp: at, detail: 1, preventDefault: () => { stopped = true }, stopPropagation() {} } as unknown as MouseEvent)
    return stopped
  }
  press(guard, 10_000, 300, 200)
  assert.equal(press(guard, 10_200, 300, 200, null), "", "nothing has changed yet")
  switchAt(guard, 10_240)
  assert.equal(lift(10_290), true)
  // A program that reads the page aloud can click without a press before it. That works again soon.
  assert.equal(lift(10_900), false)
})
