import "../test-support/render"
import { mount, page, tab } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { createElement } from "react"

/** What is pressed: `inside` are the elements around it, by the words the hook looks for. */
class Pressed {
  constructor(private inside: Record<string, unknown> = {}) {}
  closest(selector: string) {
    return this.inside[selector] ?? null
  }
}
class Link {
  target = ""
  constructor(public href: string) {}
  hasAttribute() {
    return false
  }
}
Object.assign(globalThis, { Element: Pressed, HTMLAnchorElement: Link })
// Node takes a listener away only when `capture` is written out, a browser also after `true`.
const takeAway = page.removeEventListener.bind(page)
page.removeEventListener = (type, listener, options) =>
  takeAway(type, listener, typeof options === "boolean" ? { capture: options } : options)

const signOut = new Pressed({ "[data-leaves-page]": {} })
const menuLink = new Pressed({ "a[href]": new Link("https://admin.example.test/drivers") })
const saveButton = new Pressed()

const MESSAGE = "You have phone numbers that are not saved. Leave this page and lose them?"

/** A page with the guard; `press` tells if the press still reaches the button. */
async function openPage(t: TestContext, unsaved: boolean) {
  const { useUnsavedChangesGuard } = await import("./use-unsaved-changes")
  const questions: string[] = []
  let answer = false
  Object.assign(tab, {
    location: { href: "https://admin.example.test/office-phone" },
    confirm: (question: string) => {
      questions.push(question)
      return answer
    },
  })
  t.after(
    await mount(
      createElement(function Page() {
        useUnsavedChangesGuard(unsaved, MESSAGE)
        return null
      }),
    ),
  )
  return {
    questions,
    press(on: Pressed, stay = true) {
      answer = !stay
      const event = Object.assign(new Event("click", { cancelable: true }), { button: 0 })
      Object.defineProperty(event, "target", { value: on })
      page.dispatchEvent(event)
      return !event.cancelBubble && !event.defaultPrevented
    },
  }
}

test("Sign out with something unsaved asks first, like a link in the menu", async (t) => {
  const { questions, press } = await openPage(t, true)
  for (const on of [signOut, menuLink]) {
    assert.equal(press(on), false, "stays")
    assert.equal(press(on, false), true, "leaves")
  }
  assert.deepEqual(questions, Array(4).fill(MESSAGE))
})

test("a button that stays on the page asks nothing", async (t) => {
  const { questions, press } = await openPage(t, true)
  assert.equal(press(saveButton), true)
  assert.deepEqual(questions, [])
})

test("when all is saved, Sign out asks nothing", async (t) => {
  const { questions, press } = await openPage(t, false)
  assert.equal(press(signOut), true)
  assert.deepEqual(questions, [])
})
