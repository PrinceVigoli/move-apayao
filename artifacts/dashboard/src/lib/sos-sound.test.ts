import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { fakeAudio } from "../test-support/audio"
import { createSosSound } from "./sos-sound"

/** A browser with a sound, for one test. */
function browser(t: TestContext, { allowed }: { allowed: boolean }) {
  const audio = fakeAudio(allowed)
  const before = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = { AudioContext: audio.AudioContext }
  t.after(() => {
    ;(globalThis as { window?: unknown }).window = before
  })
  return audio
}

test("the alarm lasts about 3 seconds, at half of the full volume", async (t) => {
  const audio = browser(t, { allowed: true })
  const sound = createSosSound()
  assert.equal(await sound.unlock(), true)
  assert.equal(sound.play(), true)
  const notes = audio.heard()
  const seconds = Math.max(...notes.map((n) => n.to)) - Math.min(...notes.map((n) => n.from))
  assert.ok(seconds > 2.7 && seconds < 3.3, `${seconds} s`)
  assert.equal(Math.max(...notes.flatMap((n) => n.volumes)), 0.5)
  assert.ok(notes.every((n) => n.wave === "square"), "a soft tone of the same volume is much harder to hear")
  // One note at a time: two together would be louder than that, and scratch.
  const inOrder = [...notes].sort((a, b) => a.from - b.from)
  for (const [i, note] of inOrder.entries()) assert.ok(i === 0 || note.from >= inOrder[i - 1]!.to)
})

test("a second press starts the tone again, not a second one on top of it", async (t) => {
  const audio = browser(t, { allowed: true })
  t.mock.timers.enable({ apis: ["Date"] })
  const sound = createSosSound()
  await sound.unlock()
  sound.play()
  const once = audio.heard().length
  t.mock.timers.tick(1_000)
  sound.play()
  assert.equal(audio.heard().length, once)
  sound.stop()
  assert.equal(audio.heard().length, 0)
})

test("a browser that does not allow the sound gives an answer within a second, not silence", { timeout: 5_000 }, async (t) => {
  const audio = browser(t, { allowed: false })
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const sound = createSosSound()
  let answer: boolean | null = null
  const asked = sound.unlock().then((ok) => (answer = ok))
  await Promise.resolve()
  t.mock.timers.tick(999)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(answer, null)
  t.mock.timers.tick(1)
  await asked
  assert.equal(answer, false)
  assert.equal(sound.play(), false)

  // The next click is a new chance, with the same sound.
  audio.allowed = true
  assert.equal(await sound.unlock(), true)
  assert.equal(sound.play(), true)
  assert.equal(audio.contexts.length, 1)
})

test("a press rings, or says that the browser stays silent", async (t) => {
  const audio = browser(t, { allowed: true })
  assert.equal(await createSosSound().ring(), true)
  assert.ok(audio.heard().length > 0)

  audio.allowed = false
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const refused = createSosSound().ring()
  t.mock.timers.tick(1_000)
  assert.equal(await refused, false)
})

test("only the last press counts, and none after somebody has switched the sound off", async (t) => {
  const audio = browser(t, { allowed: false })
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const sound = createSosSound()
  const presses = [sound.ring(), sound.ring()]
  audio.allow()
  assert.deepEqual(await Promise.all(presses), [null, true])
  assert.ok(audio.heard().length > 0)

  const late = sound.ring()
  sound.stop()
  assert.equal(await late, null)
  assert.equal(audio.heard().length, 0)
})

test("whoever shows the state of the sound hears at once when it starts and when it breaks off", async (t) => {
  const audio = browser(t, { allowed: true })
  const sound = createSosSound()
  const seen: boolean[] = []
  const stop = sound.subscribe(() => seen.push(sound.isUnlocked()))
  await sound.unlock()
  audio.turn("interrupted") // a phone call, or the laptop was closed
  audio.turn("running")
  assert.deepEqual(seen, [true, false, true])
  stop()
  audio.turn("suspended")
  assert.equal(seen.length, 3)
})

test("a browser without sound: no error, only a no", async (t) => {
  browser(t, { allowed: true })
  ;(globalThis as { window?: unknown }).window = {}
  const sound = createSosSound()
  assert.equal(await sound.unlock(), false)
  assert.equal(sound.play(), false)
  sound.stop()
})
