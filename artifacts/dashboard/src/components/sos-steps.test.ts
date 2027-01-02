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
const { EMERGENCY_CARD_TITLE } = await import("./emergency-phones-card")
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
  sinceRead: 0,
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
    "Ask what happened and when: without signal a phone sends the SOS later.",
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
    "Write what happened and close the SOS. Until then Wilma can't send a new one.",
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
  assert.match(shown, /\|Call the driver\|No phone number is saved for this driver\.\|3\|No answer/)
  assert.match(shown, /the driver sees that help is coming\./)
})

test("a missing number says so, and who may change it comes to the right one of the two cards on that page", () => {
  assert.match(text(steps()), /\|Hospital of Luna\|No number is saved\.\|/)
  assert.match(html(steps()), /<a[^>]*href="\/office-phone\?show=emergency"[^>]*>Office phone<\/a>/)
  assert.ok(text(steps()).replaceAll("&quot;", '"').includes(`|Office phone|, under "${EMERGENCY_CARD_TITLE}".|`), text(steps()))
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
  assert.match(markup, /<select[^>]* data-typed-for-now=/, "it only chooses what to look at: a new version of the page need not wait for it")
  assert.match(markup, /<option value="province">The province<\/option>/)
  assert.equal(markup.match(/<option/g)?.length, 8, "the province and its seven towns")
})

test("the place stands beside the numbers as long as the map is further down, with its age", () => {
  assert.match(
    text(steps()),
    /read the place to them\.\|About 1\.8 km southwest of Tumog, Luna\|The phone sent this place 20 seconds ago\.\|/,
  )
  const old = steps({ sos: anSos({ latestLocation: aPlace({ ageSeconds: 7_200, stale: true }) }) })
  assert.match(html(old), /<p class="[^"]*text-warning[^"]*">This place is old: the phone sent it 2 hours ago\.<\/p>/)
  assert.match(text(steps({ sinceRead: 120 })), /\|This place is old: the phone sent it 2 minutes ago\.\|/)
  assert.match(html(steps()), /href="https:\/\/www\.openstreetmap\.org\/copyright"/)
  const unknown = steps({ sos: anSos({ latestLocation: aPlace({ near: null }) }) })
  assert.match(text(unknown), /read the place to them\.\|18\.30980, 121\.36600\|/)
  assert.doesNotMatch(html(unknown), /openstreetmap/)
})

test("without a place nobody is told to read it: the step says what there is to tell instead", () => {
  const shown = text(steps({ sos: anSos({ latestLocation: null }) }))
  assert.match(
    shown,
    /\|Call one of these\. The phone has not sent a place, so tell them who the driver is, the vehicle and the ride\.\|/,
  )
  assert.doesNotMatch(shown, /read the place/)
})

test("numbers of a town where the driver may not be say so, also when they are the province's", () => {
  const lost = steps({ sos: anSos({ latestLocation: null }) })
  assert.match(html(lost), /<p class="[^"]*text-warning[^"]*">It is not known in which town Wilma is\. The numbers below are for Luna, the driver's own town\.<\/p>/)
  assert.doesNotMatch(text(steps()), /It is not known|The place is old/)
  assert.doesNotMatch(text(steps({ ...lost, town: "Pudtol" })), /It is not known/, "chosen by hand")
})

test("a town admin calls the provincial office, which closes the SOS", () => {
  const props = steps({ mayClose: false, provincePhone: "09170009900" })
  assert.match(
    text(props),
    /\|Is the driver safe\?\|Tell the provincial office\. It closes the SOS\. Until then Wilma can't send a new one\.\|Provincial office\|0917 000 9900\|/,
  )
  assert.doesNotMatch(text(props), /\|Close the SOS\|/)
  assert.match(text(props), /\|I take it\|/, "taking it is allowed")
  assert.match(
    text(steps({ mayClose: false })),
    /\|Tell the provincial office\. It closes the SOS\. Until then Wilma can't send a new one\.\|The number of the provincial office is not here\. Use the one that you know\.\|/,
  )
  assert.match(text(steps({ mayClose: false, provincePhone: undefined })), /can't send a new one\.\|Loading the number…\|/, "not known yet")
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
