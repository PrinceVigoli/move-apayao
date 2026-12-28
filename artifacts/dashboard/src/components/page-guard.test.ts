import { elementsIn, textOf } from "../test-support/render"
import { mount, tab } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { Suspense, act, createElement, lazy, useState, type ReactElement } from "react"
import { ErrorState } from "./query-state"

const { PageGuard } = await import("./page-guard")

test("a page that can't be opened says so in its own place, with a button that loads it again", () => {
  assert.deepEqual(PageGuard.getDerivedStateFromError(), { failed: true })
  const guard = new PageGuard({ children: "the page" })
  assert.equal(guard.render(), "the page")
  guard.state = { failed: true }
  const box = elementsIn(guard.render()).find((el) => el.type === ErrorState)!
  assert.equal(box.props.title, "This page could not be opened")
  assert.equal(box.props.message, "Check your connection and try again.")
  let loaded = 0
  Object.assign(tab, { location: { reload: () => loaded++ } })
  ;(box.props.onRetry as () => void)()
  assert.equal(loaded, 1, "React keeps a page file that was lost once, so only loading everything again helps")
  assert.equal(textOf(guard.render()), "")
})

test("what stands beside the guard goes on when a page is lost, and another page opens", async (t) => {
  t.mock.method(console, "error", () => {})
  let shows = ""
  /** Without the box, because there is no browser here that could draw it. */
  class Guard extends PageGuard {
    render() {
      return this.state.failed ? ((shows = "lost"), null) : this.props.children
    }
  }
  const Lost = lazy(() => Promise.reject(new TypeError("Failed to fetch dynamically imported module")))
  const Drivers = () => ((shows = "drivers"), null)
  let go!: (path: string) => void
  let alarm = 0
  const Alarm = () => (alarm++, null)
  const settle = () => new Promise(setImmediate)
  const end = await mount(
    createElement(function Shell() {
      const [path, setPath] = useState("/drivers")
      go = setPath
      const page: ReactElement = path === "/drivers" ? createElement(Drivers) : createElement(Lost)
      return [
        createElement(Alarm, { key: "alarm" }),
        createElement(Guard, { key: path }, createElement(Suspense, { fallback: null }, page)),
      ]
    }),
  )
  assert.equal(shows, "drivers")
  await act(async () => (go("/sos/7"), settle()))
  assert.equal(shows, "lost")
  const before = alarm
  await act(async () => (go("/drivers"), settle()))
  assert.equal(shows, "drivers")
  assert.ok(alarm > before, "the alarm is still there")
  await end()
})
