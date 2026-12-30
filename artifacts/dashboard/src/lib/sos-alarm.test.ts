import { elementsIn, textOf } from "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { SOUND_REFUSED, alarmLine, alarmTexts, soundTested, soundTestedAbove, type AlarmLine } from "./sos-alarm"

const ringing = { loaded: true, feedOk: true, muted: false, running: true, phone: false, discarded: false }

test("a computer says whether it can ring, and what a click does about it", () => {
  assert.deepEqual(alarmLine(ringing), {
    tone: "good",
    text: "The sound is on.",
    button: "Test",
  })
  assert.deepEqual(alarmLine({ ...ringing, running: false }), {
    tone: "warning",
    text: "This computer can't ring for an SOS yet.",
    button: "Turn the sound on",
  })
  assert.deepEqual(alarmLine({ ...ringing, muted: true }), {
    tone: "warning",
    text: "The SOS sound is switched off on this computer.",
    button: "Turn the sound on",
  })
})

test("a phone promises less: it rings only with the page on its screen", () => {
  const phone = { ...ringing, phone: true }
  assert.deepEqual(alarmLine(phone), {
    tone: "good",
    text: "This phone rings only while this page is open on the screen.",
    button: "Test",
  })
  assert.equal(alarmLine({ ...phone, running: false })?.text, "This phone can't ring for an SOS yet.")
  assert.equal(alarmLine({ ...phone, muted: true })?.text, "The SOS sound is switched off on this phone.")
})

test("a page that the browser had thrown away to save memory did not ring, and says so when it comes back", () => {
  const back = { ...ringing, running: false, discarded: true }
  assert.deepEqual(alarmLine(back), {
    tone: "warning",
    text: "The browser had closed this page to save memory. It did not ring in that time.",
    button: "Turn the sound on",
  })
  assert.equal(alarmLine({ ...back, phone: true })?.text, "The phone had closed this page. It did not ring in that time.")
  // With the sound on again it is over.
  assert.equal(alarmLine({ ...back, running: true })!.text, "The sound is on.")
  assert.match(alarmLine({ ...back, muted: true })!.text, /switched off/)
})

test("a sound that somebody switched off is called so, also when the browser would not play it", () => {
  assert.match(alarmLine({ ...ringing, muted: true, running: false })!.text, /switched off/)
})

test("no word about the sound before the first answer, or while the server can't be asked", () => {
  for (const muted of [true, false]) for (const running of [true, false]) {
    assert.equal(alarmLine({ ...ringing, muted, running, loaded: false }), null)
    assert.equal(alarmLine({ ...ringing, muted, running, feedOk: false }), null, "a green line would promise an alarm that can't come")
  }
})

// --- how it looks ------------------------------------------------------------------

type LineProps = { line: AlarmLine; refused?: boolean; tested?: boolean; phone?: boolean; leaving?: boolean }

async function drawn({ line, refused = false, tested = false, phone = false, leaving = false }: LineProps) {
  const { SosSoundLine } = await import("../components/sos-sound-line")
  let presses = 0
  const props = { line, refused, tested, phone, leaving, onPress: () => presses++ }
  const html = renderToStaticMarkup(createElement(SosSoundLine, props)).replaceAll("&#x27;", "'")
  const button = elementsIn(SosSoundLine(props)).find((e) => typeof e.props.onClick === "function")!
  return {
    html,
    button,
    press: () => (button.props.onClick as () => void)(),
    presses: () => presses,
    /** The words that are seen. */
    says: /<span class="\[grid-area:1\/1\]">([^<]*)</.exec(html)![1],
    /** The room the line keeps: everything that is laid out but not seen. */
    room: [...html.matchAll(/<span aria-hidden="true" class="[^"]*\binvisible\b[^"]*">([^<]+)<\/span>/g)].map((m) => m[1]),
  }
}

test("the line shows its words once, with a crossed loudspeaker while it can't ring", async () => {
  const off = await drawn({ line: alarmLine({ ...ringing, running: false })! })
  assert.equal(off.says, "This computer can't ring for an SOS yet.")
  assert.match(off.html, /lucide-volume-x/)
  assert.match(textOf(off.button), /Turn the sound on$/)

  const on = await drawn({ line: alarmLine(ringing)! })
  assert.equal(on.says, "The sound is on.")
  assert.match(on.html, /lucide-volume-2/)
  assert.match(textOf(on.button), /Test the SOS sound$/, "\"Test\" alone says nothing to somebody who only hears the page")
  on.press()
  assert.equal(on.presses(), 1)
})

test("the line keeps its size when the first click on a page starts the sound, so that click does not miss", async () => {
  const states = [ringing, { ...ringing, running: false }, { ...ringing, muted: true }].map((state) => alarmLine(state)!)
  for (const phone of [false, true]) {
    const rooms = await Promise.all(states.map((line) => drawn({ line, phone })))
    for (const { room } of rooms) assert.deepEqual(room, rooms[0]!.room)
    // The room is that of everything it can say here.
    for (const running of [true, false]) for (const muted of [true, false]) {
      assert.ok(rooms[0]!.room.includes(alarmLine({ ...ringing, phone, running, muted })!.text))
      assert.ok(rooms[0]!.room.includes(alarmLine({ ...ringing, phone, running, muted, discarded: true })!.text))
    }
    assert.ok(rooms[0]!.room.includes(SOUND_REFUSED))
    assert.ok(rooms[0]!.room.includes(soundTestedAbove(phone)))
    assert.ok(rooms[0]!.room.includes("Turn the sound on"))
  }
})

test("after a test the line says what to do when nothing was heard: only a person can know that", async () => {
  assert.equal(soundTested(false), "You should hear the alarm now. No sound? Turn up the volume of this computer.")
  assert.equal(soundTested(true), "You should hear it now. No sound? Check the volume and the silent mode.")
  // The line goes away a moment later, and its button with it.
  assert.equal(soundTestedAbove(false), "You should hear the alarm now. No sound? Turn up the volume, then test it again on the page SOS.")
  assert.equal(soundTestedAbove(true), soundTested(true))
  assert.equal((await drawn({ line: alarmLine(ringing)!, tested: true })).says, soundTestedAbove(false))
  for (const phone of [false, true]) assert.ok(!alarmTexts(phone).includes(soundTested(false)), "no room is kept for what is never said here")
})

test("a line that only waits to go says something short, and shows no button that is gone before it is reached", async () => {
  const leaving = await drawn({ line: alarmLine(ringing)!, leaving: true })
  assert.equal(leaving.says, "The sound is on.")
  const look = String(leaving.button.props.className)
  assert.match(look, /(^| )invisible( |$)/, "not seen and not read out")
  // It is the button that is just being pressed, or that the keyboard is on: then it stays.
  assert.match(look, /(^| )active:visible( |$)/)
  assert.match(look, /(^| )focus-visible:visible( |$)/)
  assert.deepEqual(leaving.room, (await drawn({ line: alarmLine(ringing)! })).room, "nothing moves")
  for (const other of [{}, { tested: true }, { refused: true }]) {
    assert.doesNotMatch(String((await drawn({ line: alarmLine(ringing)!, ...other })).button.props.className), /(^| )invisible( |$)/)
  }
})

test("when the browser says no, the line says so and what to do", async () => {
  const warning = alarmLine({ ...ringing, running: false })!
  assert.equal(SOUND_REFUSED, "The browser did not allow the sound. Click the button once more.")
  assert.equal((await drawn({ line: warning, refused: true })).says, SOUND_REFUSED)
})
