interface Note {
  /** When it was ordered, in ms. Starts and ends are in seconds, as in a browser. */
  ordered: number
  from: number
  to: number
  volumes: number[]
  wave: string
}

/** A browser's sound, as far as the alarm uses it. It keeps the notes instead of playing them. */
export function fakeAudio(allowed: boolean) {
  const contexts: FakeAudioContext[] = []
  const notes: Note[] = []
  const waiting: (() => void)[] = []

  class FakeAudioContext {
    state = "suspended"
    destination = {}
    onstatechange: (() => void) | null = null
    constructor() {
      contexts.push(this)
    }
    get currentTime() {
      return Date.now() / 1000
    }
    resume() {
      // As the standard says it: not allowed is no "no", the promise just stays open.
      if (!audio.allowed) return new Promise<void>((go) => waiting.push(go))
      return Promise.resolve().then(() => this.turn("running"))
    }
    turn(state: string) {
      this.state = state
      this.onstatechange?.()
    }
    createGain() {
      const volumes: number[] = []
      const set = (value: number) => void volumes.push(value)
      return { volumes, gain: { setValueAtTime: set, linearRampToValueAtTime: set }, connect: (to: unknown) => to, disconnect() {} }
    }
    createOscillator() {
      const note: Note = { ordered: Date.now(), from: Infinity, to: Infinity, volumes: [], wave: "sine" }
      notes.push(note)
      return {
        set type(wave: string) {
          note.wave = wave
        },
        frequency: { value: 0 },
        connect(gain: { volumes: number[] }) {
          note.volumes = gain.volumes
          return gain
        },
        disconnect() {},
        start: (at: number) => void (note.from = at),
        stop: (at = Date.now() / 1000) => void (note.to = at),
      }
    }
  }

  const audio = {
    /** Whether the next click or key may start the sound. */
    allowed,
    AudioContext: FakeAudioContext,
    contexts,
    /** The browser stops or starts the sound by itself. */
    turn: (state: string) => contexts.at(-1)!.turn(state),
    /** The browser changes its mind while the page is still waiting. */
    allow() {
      audio.allowed = true
      audio.turn("running")
      waiting.splice(0).forEach((go) => go())
    },
    /** The notes that can be heard from this moment on. */
    heard: () => notes.filter((note) => note.to > Math.max(note.from, Date.now() / 1000)),
    /** The moments at which the alarm started. */
    rings: () => [...new Set(notes.map((note) => note.ordered))],
  }
  return audio
}
