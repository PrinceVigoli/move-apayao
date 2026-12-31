import { elementsIn, textOf } from "../test-support/render"
import { run, tab } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { mock, type TestContext } from "node:test"
import { act } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { offerAlarm } from "@/lib/alarm-test"

async function openCard(t: TestContext, { phone = false } = {}) {
  Object.assign(tab, { matchMedia: (query: string) => ({ matches: phone && query === "(pointer: coarse)" }) })
  const { SosAlarmTest } = await import("./sos-alarm-test")
  const card = await run(SosAlarmTest)
  t.after(card.end)
  const html = () => renderToStaticMarkup(card.tree()).replaceAll("&#x27;", "'")
  const button = () => elementsIn(card.tree()).find((element) => "onClick" in element.props)!
  return {
    text: () => html().replace(/<[^>]+>/g, ""),
    /** What a screen reader is told. */
    result: () => /role="status"[^>]*>([^<]*)</.exec(html())?.[1],
    button: () => textOf(button()),
    press: () => act(async () => (button().props.onClick as () => void)()),
    wait: (seconds: number) => act(async () => mock.timers.tick(seconds * 1000)),
  }
}

test("the card says when a computer rings, and that a phone promises less", async (t) => {
  const computer = await openCard(t)
  assert.match(computer.text(), /^The alarm for an SOS/)
  assert.ok(
    computer
      .text()
      .includes(
        "When a driver presses SOS, this computer rings. Keep MOVE Apayao open in the browser, on any page, and keep the computer awake. Click on the page once after you open it: before that, the browser allows no sound. Test the alarm in the morning: only you can hear if the loudspeaker is on.",
      ),
    computer.text(),
  )
  assert.equal(computer.button(), "Test the alarm")
  const phone = await openCard(t, { phone: true })
  assert.ok(
    phone
      .text()
      .includes(
        "When a driver presses SOS, this phone rings, but only while MOVE Apayao is open on the screen. Tap the page once after you open it: before that, the browser allows no sound. Test the alarm in the morning: only you can notice if the phone is in silent mode.",
      ),
    phone.text(),
  )
})

test("a press rings, and then the card says what to do when nothing was heard", async (t) => {
  let answer: boolean | null = true
  let presses = 0
  t.after(
    offerAlarm(async () => {
      presses++
      return answer
    }),
  )
  const card = await openCard(t)
  assert.equal(card.result(), "", "the place for the answer is there from the start, or nobody hears it")
  await card.press()
  assert.equal(presses, 1)
  assert.equal(card.result(), "You should hear the alarm now. No sound? Turn up the volume of this computer.")
  answer = false
  await card.press()
  assert.equal(card.result(), "The browser did not allow the sound. Click the button once more.")
  answer = null
  await card.press()
  assert.equal(card.result(), "", "a real SOS rings now")

  const phone = await openCard(t, { phone: true })
  answer = true
  await phone.press()
  assert.equal(phone.result(), "You should hear it now. No sound? Check the volume and the silent mode.")
})

test("a page that stays open does not say for hours that the alarm is to be heard now, or that it was refused", async (t) => {
  let answer = true
  t.after(offerAlarm(async () => answer))
  // React keeps the timers that it finds when it is loaded.
  await import("react-dom/client")
  mock.timers.enable({ apis: ["setTimeout"] })
  t.after(() => mock.timers.reset())
  const card = await openCard(t)
  await card.press()
  await card.wait(10)
  await card.press()
  await card.wait(14)
  assert.match(card.result()!, /^You should hear the alarm now/, "the second press counts")
  await card.wait(2)
  assert.equal(card.result(), "")
  answer = false
  await card.press()
  assert.match(card.result()!, /^The browser did not allow/)
  await card.wait(16)
  assert.equal(card.result(), "", "the sound may work by now")
})
