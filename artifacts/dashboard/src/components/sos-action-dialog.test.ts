import { elementsIn, textOf } from "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"
import { createElement, type ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Router } from "wouter"
import { anSos, closedSos, takenSos } from "../test-support/sos"

const { SosActionView, SosTakenView } = await import("./sos-action-dialog")
const { CallRow } = await import("./sos-steps")
const { SosStatusBadge } = await import("./sos-status-badge")
const { AlertDialog } = await import("@/components/ui/alert-dialog")
const { Button } = await import("@/components/ui/button")

type Props = ComponentProps<typeof SosActionView>
const nothing = () => {}
const view = (over: Partial<Props>): Props => ({
  action: "acknowledge",
  driver: "Wilma Accad",
  label: "SOS: Wilma Accad · CT-122 · 2 min ago",
  anotherWaits: false,
  noPhone: false,
  draft: { result: null, note: "" },
  onDraft: nothing,
  sending: false,
  problem: null,
  onSend: nothing,
  onBack: nothing,
  ...over,
})
const closing = (over: Partial<Props> = {}) => view({ action: "resolve", ...over })

const text = (props: Props) =>
  renderToStaticMarkup(createElement(AlertDialog, { open: true }, createElement(SosActionView, props)))
    .replace(/&#x27;/g, "'")
    .replace(/<[^>]+>/g, "|")
    .replace(/\|+/g, "|")
/** The words alone, without the marks where one element ends. */
const words = (props: Props) => text(props).replace(/\|/g, "")

const elements = (props: Props) => elementsIn(SosActionView(props))
const button = (props: Props, name: string) => elements(props).find((el) => el.type === Button && textOf(el) === name)
function press(props: Props, name: string) {
  const el = button(props, name)
  assert.ok(el, `no button "${name}"`)
  ;(el.props.onClick as () => void)()
}

test("the badge says who takes care of it, in words and not only in colour", () => {
  const badge = (sos: ComponentProps<typeof SosStatusBadge>["sos"]) =>
    renderToStaticMarkup(createElement(SosStatusBadge, { sos })).replace(/<[^>]+>/g, "")
  assert.equal(badge(anSos()), "Nobody has taken it yet")
  assert.equal(badge(takenSos()), "Rosa Tamayo takes care of it")
  assert.equal(badge(takenSos({ acknowledgedBy: { id: "x", name: null } })), "An admin takes care of it")
  assert.equal(badge(closedSos()), "Closed")
  assert.equal(badge(closedSos({ cancelledByReporter: true })), "The driver ended it")
})

test("before somebody takes an SOS the dialog says what happens and what comes next", () => {
  const shown = text(view({}))
  assert.match(shown, /\|Do you take the SOS from Wilma Accad\?\|/)
  assert.match(
    shown,
    /\|The sound stops on all computers, and Wilma's phone shows that the office is responding\. Then call Wilma\.\|/,
  )
  // Silence would not be true while another driver still waits, and that one may have been made silent.
  assert.match(
    text(view({ anotherWaits: true })),
    /\|Wilma's phone shows that the office is responding\. Then call Wilma\. Another SOS is still waiting\.\|/,
  )
  // Nobody can call a driver whose number is not saved.
  for (const anotherWaits of [false, true]) assert.doesNotMatch(text(view({ anotherWaits, noPhone: true })), /call/i)
  const pressed: string[] = []
  const props = view({ onSend: () => pressed.push("send"), onBack: () => pressed.push("back") })
  press(props, "I take it")
  press(props, "Go back")
  assert.deepEqual(pressed, ["send", "back"])
})

test("an SOS whose driver has no name is still told apart", () => {
  const shown = text(view({ driver: null, label: "SOS: Unknown driver · CT-122 · 2 min ago" }))
  assert.match(shown, /\|Do you take this SOS\?\|/)
  assert.match(shown, /SOS: Unknown driver · CT-122 · 2 min ago/)
  assert.match(shown, /the driver's phone shows that the office is responding\. Then call the driver\./)
})

test("after \"I take it\" the window shows the number to call, and the way to the rest", () => {
  const closed: string[] = []
  const props = { title: "You take care of this SOS", driver: "Wilma Accad", phone: "09170001109", path: "/sos/7", anotherWaits: false, onClose: () => closed.push("closed") }
  const parts = elementsIn(SosTakenView(props))
  const call = parts.find((el) => el.type === CallRow)!
  assert.deepEqual([call.props.whom, call.props.phone, call.props.main], ["Wilma", "09170001109", true])
  const drawn = (over: Partial<typeof props> | { driver: null; phone: null }) =>
    renderToStaticMarkup(
      createElement(Router, { ssrPath: "/" }, createElement(AlertDialog, { open: true }, createElement(SosTakenView, { ...props, ...over }))),
    ).replace(/&#x27;/g, "'")
  const html = drawn({})
  const shown = html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|")
  assert.match(shown, /\|You take care of this SOS\|Call Wilma now\.\|0917 000 1109\|Call\|/)
  assert.match(shown, /\|The place and the other numbers are on the page of this SOS\.\|/)
  // The red bar with the other driver lies dark behind the window.
  assert.doesNotMatch(shown, /Another SOS/)
  assert.match(drawn({ anotherWaits: true }), />Another SOS is waiting\. Close this window to see it\.</)
  // The number is the loud one; the page is the second way.
  const look = (page: string) => /<a[^>]*href="\/sos\/7"[^>]*>Open the SOS</.exec(page)![0]
  assert.match(look(html), /class="[^"]*\bbg-background\b|class="[^"]*\bborder\b/)
  assert.doesNotMatch(look(html), /\bbg-primary\b/)
  const link = parts.find((el) => el.props.href === "/sos/7")!
  ;(link.props.onClick as () => void)()
  ;(parts.find((el) => el.type === Button && textOf(el) === "Close")!.props.onClick as () => void)()
  assert.deepEqual(closed, ["closed", "closed"], "the window is gone when the page opens")

  const without = drawn({ driver: null, phone: null })
  assert.match(without, />No phone number is saved for this driver\.</)
  assert.match(look(without), /\bbg-primary\b/)
  assert.doesNotMatch(without, /Call the driver now/)
})

test("while the closing question is open it says when another driver needs help, and which button leads there", () => {
  assert.doesNotMatch(text(closing()), /Another SOS/)
  assert.match(text(closing({ anotherWaits: true })), /\|Another SOS is waiting\. Press “Go back” to see it\.\|/)
})

test("closing asks how it ended, and works only after a choice", () => {
  const shown = text(closing())
  assert.match(shown, /\|Close the SOS from Wilma Accad\?\|/)
  assert.match(shown, /\|How did it end\?\|Help came\|The driver is safe\|False alarm\|Something else\|/)
  assert.match(shown, /\|What happened\? \(if you want\)\|/)
  assert.match(words(closing()), /No health details and no passenger names\./)

  assert.equal(button(closing(), "Close the SOS")!.props.disabled, true)
  let sent = 0
  const chosen = closing({ draft: { result: "false_alarm", note: "" }, onSend: () => (sent += 1) })
  assert.equal(button(chosen, "Close the SOS")!.props.disabled, false)
  press(chosen, "Close the SOS")
  assert.equal(sent, 1)
})

test("a choice and the note are kept together", () => {
  const drafts: unknown[] = []
  const props = closing({ draft: { result: "help_came", note: "The police came." }, onDraft: (draft) => drafts.push(draft) })
  const inputs = elements(props).filter((el) => el.type === "input")
  assert.deepEqual(inputs.map((el) => el.props.checked), [true, false, false, false])
  ;(inputs[1]!.props.onChange as () => void)()

  const note = elements(props).find((el) => el.props.maxLength === 300)!
  assert.equal(note.props.value, "The police came.")
  ;(note.props.onChange as (event: unknown) => void)({ target: { value: "The police came at 6:20 PM." } })
  assert.deepEqual(drafts, [
    { result: "driver_safe", note: "The police came." },
    { result: "help_came", note: "The police came at 6:20 PM." },
  ])
})

test("the keyboard starts at the safe button, and in the closing question at the choice", () => {
  const first = (props: Props) => elements(props).filter((el) => el.props["data-autofocus"]).map((el) => el.props.value ?? textOf(el))
  assert.deepEqual(first(view({})), ["Go back"])
  assert.deepEqual(first(closing()), ["help_came"])
  assert.deepEqual(first(closing({ draft: { result: "other", note: "" } })), ["other"])
})

test("when sending fails, what was typed stays and can be sent again", () => {
  let sent = 0
  const props = closing({
    draft: { result: "help_came", note: "The police came." },
    problem: { again: true, copy: { title: "Could not close the SOS", description: "The server did not answer." } },
    onSend: () => (sent += 1),
  })
  const markup = renderToStaticMarkup(createElement(AlertDialog, { open: true }, createElement(SosActionView, props)))
  assert.match(markup, /role="alert"[^>]*>.*Could not close the SOS.*The server did not answer\./)
  assert.match(markup, />The police came\.<\/textarea>/)
  assert.match(markup, /<input[^>]*checked=""[^>]*value="help_came"/)
  assert.doesNotMatch(markup, /is not saved/)
  press(props, "Close the SOS")
  assert.equal(sent, 1)
})

test("when somebody else has closed it, the typed note can still be read but no longer sent", () => {
  const problem = { again: false, copy: { title: "Already closed", description: "Rosa Tamayo has already closed this SOS." } }
  const props = closing({ draft: { result: "help_came", note: "The police came." }, problem })
  assert.equal(button(props, "Close the SOS"), undefined)
  assert.ok(button(props, "Go back"))
  const shown = text(props)
  assert.match(shown, /Rosa Tamayo has already closed this SOS\./)
  assert.match(shown, /\|The police came\.\|/)
  assert.match(shown, /What you wrote is not saved\. Copy it if you need it\./)
  assert.doesNotMatch(text(closing({ problem })), /is not saved/, "nothing was written")
})

test("the own first press had closed it: one sentence about what is saved, and not in the box for faults", () => {
  const copy = { title: "The SOS is closed", description: "Your first press had already closed it.", own: true }
  const props = closing({ draft: { result: "help_came", note: "The police came." }, problem: { again: false, copy } })
  assert.match(text(props), /\|The SOS is closed\|Your first press had already closed it\.\|/)
  assert.doesNotMatch(text(props), /What you wrote is not saved/)
  const markup = renderToStaticMarkup(createElement(AlertDialog, { open: true }, createElement(SosActionView, props)))
  assert.doesNotMatch(/<div role="alert"[^>]*>/.exec(markup)![0], /destructive/)
})

test("while it is being sent nothing can be pressed twice, and the window stays", () => {
  const pressed: string[] = []
  const props = closing({
    draft: { result: "help_came", note: "" },
    sending: true,
    onSend: () => pressed.push("send"),
    onBack: () => pressed.push("back"),
  })
  press(props, "Sending…")
  press(props, "Go back")
  assert.deepEqual(pressed, [])
  // Switched off for real, the button would lose the keyboard's place.
  const send = button(props, "Sending…")!
  assert.deepEqual([send.props["aria-disabled"], send.props.disabled], [true, false])
})
