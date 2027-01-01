import { elementsIn } from "../test-support/render"
import { mount, tab } from "../test-support/mount"
import assert from "node:assert/strict"
import test from "node:test"
import { Suspense, act, createElement, lazy, useState, type ComponentProps, type ReactElement } from "react"
import { ErrorState } from "./query-state"

const { PageGuard } = await import("./page-guard")
const settle = () => new Promise(setImmediate)

/** What stands in the place of a page that was lost. It is not drawn: there is no browser here. */
let box: ComponentProps<typeof ErrorState> | undefined
let isMarked = false
class Guard extends PageGuard {
  render() {
    const parts = elementsIn(super.render())
    box = parts.find((el) => el.type === ErrorState)?.props
    isMarked = parts.some((el) => "data-page-lost" in el.props)
    return this.state.failed ? null : this.props.children
  }
}
const lost = () => createElement(lazy(() => Promise.reject(new TypeError("Failed to fetch dynamically imported module"))))

test("a page that can't be opened: the button loads everything again only when the line is there, else the alarm would be gone", async (t) => {
  t.mock.method(console, "error", () => {})
  let loaded = 0
  Object.assign(tab, { location: { href: "https://admin.example.ph/trips", reload: () => loaded++ } })
  const asked: unknown[] = []
  let line: () => Promise<Response> = () => Promise.reject(new TypeError("Failed to fetch"))
  t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => (asked.push([url, init.cache]), line()))
  const end = await mount(createElement(Guard, null, createElement(Suspense, { fallback: null }, lost())))
  await act(settle)
  assert.deepEqual([box?.title, box?.message], ["This page could not be opened", "Check your connection and try again."])
  assert.ok(isMarked, "a new version of the page need not wait until nobody reads this")
  const tryAgain = () => act(async () => {
    void box!.onRetry!()
    await settle()
  })
  await tryAgain()
  assert.deepEqual([loaded, box?.retrying], [0, false], "the browser would show its own page about the internet, and nothing would ring")
  line = async () => new Response("", { status: 502 })
  await tryAgain()
  assert.equal(loaded, 0)
  line = async () => new Response("<!doctype html>")
  await tryAgain()
  assert.equal(loaded, 1, "React keeps a page file that was lost once, so only loading everything again helps")
  assert.deepEqual(asked[0], ["https://admin.example.ph/trips", "no-store"])

  // Another page is opened meanwhile: that one is not loaded again under somebody's hands.
  let answer!: (page: Response) => void
  line = () => new Promise((resolve) => (answer = resolve))
  await tryAgain()
  assert.equal(box?.retrying, true)
  await end()
  answer(new Response("<!doctype html>"))
  await settle()
  assert.equal(loaded, 1)
})

test("a line that takes the question and says nothing: after ten seconds the button works again", async (t) => {
  t.mock.method(console, "error", () => {})
  t.mock.method(globalThis, "fetch", (_: string, { signal }: RequestInit) =>
    new Promise((_, reject) => signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))))
  const end = await mount(createElement(Guard, null, createElement(Suspense, { fallback: null }, lost())))
  await act(settle)
  t.mock.timers.enable({ apis: ["setTimeout"] })
  await act(async () => void box!.onRetry!())
  assert.equal(box?.retrying, true)
  await act(async () => (t.mock.timers.tick(10_000), settle()))
  assert.equal(box?.retrying, false)
  t.mock.timers.reset()
  await end()
})

test("what stands beside the guard goes on when a page is lost, and another page opens", async (t) => {
  t.mock.method(console, "error", () => {})
  let shows = ""
  const Drivers = () => ((shows = "drivers"), null)
  let go!: (path: string) => void
  let alarm = 0
  const Alarm = () => (alarm++, null)
  const sos = lost()
  const end = await mount(
    createElement(function Shell() {
      const [path, setPath] = useState("/drivers")
      go = setPath
      const page: ReactElement = path === "/drivers" ? createElement(Drivers) : sos
      return [
        createElement(Alarm, { key: "alarm" }),
        createElement(Guard, { key: path }, createElement(Suspense, { fallback: null }, page)),
      ]
    }),
  )
  assert.equal(shows, "drivers")
  await act(async () => (go("/sos/7"), settle()))
  assert.equal(box?.title, "This page could not be opened")
  shows = ""
  const before = alarm
  await act(async () => (go("/drivers"), settle()))
  assert.equal(shows, "drivers")
  assert.equal(isMarked, false)
  assert.ok(alarm > before, "the alarm is still there")
  await end()
})
