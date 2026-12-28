import { elementsIn, textOf } from "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"
import { createElement, type ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Router } from "wouter"
import { helpNumbers } from "@/lib/sos-words"
import { SOS_NOW, aHelpNumber, aPlace, anSos, closedSos, takenSos } from "../test-support/sos"

const { SosSteps } = await import("./sos-steps")
const { SosOutcome } = await import("./sos-outcome")
const { Button } = await import("@/components/ui/button")

type Props = ComponentProps<typeof SosSteps>
const NOW = new Date(SOS_NOW)
const LUNA = [
  aHelpNumber("Luna", "police", "09170002201"),
  aHelpNumber("Luna", "rescue", "0781234567"),
  aHelpNumber("Luna", "hospital", null),
]
const steps = (over: Partial<Props> = {}): Props => ({
  sos: anSos(),
  now: NOW,
  mayClose: true,
  town: "Luna",
  onTown: () => {},
  help: helpNumbers(LUNA, "Luna"),
  mayChangeNumbers: true,
  provincePhone: null,
  onAct: () => {},
  ...over,
})
const html = (props: Props) =>
  renderToStaticMarkup(createElement(Router, { ssrPath: "/sos/7" }, createElement(SosSteps, props))).replace(/&#x27;/g, "'")
const plain = (markup: string) => markup.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|")
const text = (props: Props) => plain(html(props))
/** The buttons in the look of the next step, and the links in it. */
const loud = (markup: string) => markup.match(/<(?:button|a)[^>]*class="[^"]*bg-primary text-primary-foreground[^>]*>.*?<\/(?:button|a)>/g)?.map(plain) ?? []

test("four steps in their order, each with what to do", () => {
  const shown = text(steps())
  const order = [
    "What to do now",
    "Say that you take it",
    "Then the others know, and Wilma sees that help is coming.",
    "I take it",
    "Call Wilma",
    "0917 000 1109",
    "No answer, or help is needed?",
    "Call one of these and read the place to them.",
    "Police of Luna",
    "0917 000 2201",
    "Rescue team of Luna",
    "078 123 4567",
    "Hospital of Luna",
    "Emergency number",
    "911",
    "Is the driver safe?",
    "Write what happened and close the SOS.",
    "Close the SOS",
  ]
  let at = -1
  for (const words of order) {
    const next = shown.indexOf(`|${words}|`, at)
    assert.ok(next > at, `"${words}" is missing or in the wrong place: ${shown}`)
    at = next
  }
  assert.equal(html(steps()).match(/<li/g)?.length, 4)
})

test("the numbers can be called and are written out, because Call does nothing on many computers", () => {
  const markup = html(steps())
  for (const [stored, shown] of [["09170001109", "0917 000 1109"], ["09170002201", "0917 000 2201"], ["911", "911"]]) {
    assert.match(markup, new RegExp(`<a[^>]*href="tel:${stored}"[^>]*aria-label="Call [^"]*${shown}"`), stored)
  }
  // Saved with +63: called as it is saved, read like the others.
  const abroad = html(steps({ sos: anSos({ driver: { ...anSos().driver, phone: "+639170001109" } }) }))
  assert.match(abroad, /href="tel:\+639170001109"/)
  assert.match(plain(abroad), /\|0917 000 1109\|/)
})

test("the next thing to do is the one loud button", () => {
  assert.deepEqual(loud(html(steps())), ["|I take it|"])
  assert.deepEqual(loud(html(steps({ sos: takenSos() }))), ["|Call|"], "then the driver is called")
  const noPhone = { ...anSos().driver, phone: null }
  assert.deepEqual(loud(html(steps({ sos: takenSos({ driver: noPhone }) }))), [], "no number: nothing is more important than the other calls")
})

test("once somebody has taken it, the first step says who and when, and its button is gone", () => {
  const props = steps({ sos: takenSos() })
  assert.match(text(props), /\|Say that you take it\|Rosa Tamayo took it at 6:07 PM\.\|/)
  assert.doesNotMatch(text(props), /I take it\||Then the others know/)
})

test("the buttons ask for the right action", () => {
  const asked: string[] = []
  const pressed = (props: Props, name: string) => {
    const button = elementsIn(SosSteps(props)).find((el) => el.type === Button && textOf(el) === name)
    assert.ok(button, name)
    ;(button.props.onClick as () => void)()
  }
  const props = steps({ onAct: (action) => asked.push(action) })
  pressed(props, "I take it")
  pressed(props, "Close the SOS")
  assert.deepEqual(asked, ["acknowledge", "resolve"])
})

test("a driver without a number, or without a name", () => {
  const props = steps({ sos: anSos({ driver: { id: "d", name: null, phone: null, municipality: null } }) })
  const shown = text(props)
  assert.match(shown, /\|Call the driver\|No phone number is saved for this driver\.\|/)
  assert.match(shown, /the driver sees that help is coming\./)
})

test("a missing number says so, and who may change it finds the page", () => {
  assert.match(text(steps()), /\|Hospital of Luna\|No number is saved\.\|/)
  assert.match(html(steps()), /<a[^>]*href="\/office-phone"[^>]*>Phone numbers<\/a>/)
  assert.doesNotMatch(html(steps({ mayChangeNumbers: false })), /office-phone/)
})

test("when the list can't be loaded, 911 is still there and the page says what is missing", () => {
  const failed = text(steps({ help: "failed" }))
  assert.match(failed, /The numbers of the police, the rescue team and the hospital could not be loaded\./)
  assert.match(failed, /\|Emergency number\|911\|/)
  assert.doesNotMatch(failed, /No number is saved/)

  const loading = text(steps({ help: "loading" }))
  assert.match(loading, /Loading the other numbers…/)
  assert.match(loading, /\|Emergency number\|911\|/)
})

test("the numbers of another town can be chosen", () => {
  const markup = html(steps({ town: "Pudtol" }))
  assert.match(markup, /<label[^>]*for="([^"]+)"[^>]*>Numbers for<\/label><select[^>]*id="\1"/)
  assert.match(markup, /<option value="Pudtol" selected="">Pudtol<\/option>/)
  assert.match(markup, /<option value="province">The province<\/option>/)
  assert.equal(markup.match(/<option/g)?.length, 8, "the province and its seven towns")
})

test("the place stands beside the numbers as long as the map is further down", () => {
  assert.match(text(steps()), /read the place to them\.\|About 1\.8 km southwest of Tumog, Luna\|/)
  assert.match(html(steps()), /href="https:\/\/www\.openstreetmap\.org\/copyright"/)
  const unknown = steps({ sos: anSos({ latestLocation: aPlace({ near: null }) }) })
  assert.match(text(unknown), /read the place to them\.\|18\.30980, 121\.36600\|/)
  assert.doesNotMatch(html(unknown), /openstreetmap/)
  assert.match(text(steps({ sos: anSos({ latestLocation: null }) })), /\|The phone has not sent a place\.\|/)
})

test("a town admin calls the provincial office, which closes the SOS", () => {
  const props = steps({ mayClose: false, provincePhone: "09170009900" })
  assert.match(text(props), /\|Is the driver safe\?\|Tell the provincial office\. It closes the SOS\.\|Provincial office\|0917 000 9900\|/)
  assert.doesNotMatch(text(props), /\|Close the SOS\|/)
  assert.match(text(props), /\|I take it\|/, "taking it is allowed")
  assert.doesNotMatch(text(steps({ mayClose: false })), /Provincial office\|/, "no number is saved: only the sentence")
})

const outcome = (sos: ComponentProps<typeof SosOutcome>["sos"]) =>
  plain(renderToStaticMarkup(createElement(SosOutcome, { sos, now: NOW })).replace(/&#x27;/g, "'").replace(/&quot;/g, '"'))

test("a closed SOS says who took it, who closed it, how it ended and what the office wrote", () => {
  assert.match(
    outcome(closedSos()),
    /\|What happened\|Rosa Tamayo took it at 6:07 PM\.\|Rosa Tamayo closed it at 6:20 PM\.\|How it ended\|Help came\|What the office wrote\|The Luna police brought her home\.\|/,
  )
  assert.match(outcome(closedSos()), /\|0917 000 1109\|/, "the driver can still be called")
})

test("a closed SOS without the new facts does not invent any", () => {
  const byDriver = outcome(closedSos({ acknowledgedBy: null, acknowledgedAt: null, cancelledByReporter: true, closingResult: null, closingNote: null }))
  assert.match(byDriver, /\|Nobody took it\.\|The driver ended it at 6:20 PM: "I'm safe"\.\|/)
  assert.doesNotMatch(byDriver, /How it ended|What the office wrote/)

  const older = outcome(closedSos({ closingResult: null, closingNote: null }))
  assert.match(older, /\|How it ended\|Not written\|/)
  assert.doesNotMatch(older, /What the office wrote/)
})
