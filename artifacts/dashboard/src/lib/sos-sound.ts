/**
 * The SOS alert tone, made with the Web Audio API (no audio file, no
 * package). Browsers keep an AudioContext suspended until the page has had a
 * click or key press, so `unlock()` is called from such a gesture; `play()`
 * does nothing while the context is not running.
 */

type AudioContextCtor = new () => AudioContext

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === "undefined") return null
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor }
  return w.AudioContext ?? w.webkitAudioContext ?? null
}

/** A high and a low beep, six times: about 3 s in all. */
const BEEPS: ReadonlyArray<{ at: number; freq: number }> = [0, 0.5, 1, 1.5, 2, 2.5].flatMap((at) => [
  { at, freq: 880 },
  { at: at + 0.22, freq: 660 },
])
const BEEP_LENGTH = 0.18
const VOLUME = 0.5
/** A browser that allows the sound has started it long before this. */
const START_LIMIT_MS = 1_000

export interface SosSound {
  /** True once audio may play. */
  isUnlocked(): boolean
  /** Calls `listener` whenever that changes; returns the function that ends it. */
  subscribe(listener: () => void): () => void
  /** Create or resume the audio context. Call from a click or key handler. False when there is no sound after a second. */
  unlock(): Promise<boolean>
  /** Play the alert once, from its start; false when audio is still locked or unsupported. */
  play(): boolean
  /**
   * For a press on a button: unlock and play. False when there is still no
   * sound; null when a later press, alert or `stop()` has taken over.
   */
  ring(): Promise<boolean | null>
  /** Cut off a tone that is still playing. */
  stop(): void
}

export function createSosSound(): SosSound {
  let ctx: AudioContext | null = null
  let active: OscillatorNode[] = []
  let turn = 0
  const listeners = new Set<() => void>()

  const running = () => ctx !== null && ctx.state === "running"

  const sound: SosSound = {
    isUnlocked: running,

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    async unlock() {
      const Ctor = audioContextCtor()
      if (!Ctor) return false
      try {
        if (!ctx) {
          ctx = new Ctor()
          ctx.onstatechange = () => listeners.forEach((listener) => listener())
        }
        // Without permission `resume()` gives no answer at all, so it can't be waited for alone.
        if (!running()) await Promise.race([ctx.resume(), new Promise((resolve) => setTimeout(resolve, START_LIMIT_MS))])
      } catch {
        return false
      }
      return running()
    },

    play() {
      if (!ctx || !running()) return false
      sound.stop()
      const start = ctx.currentTime + 0.02
      for (const beep of BEEPS) {
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.type = "square"
        osc.frequency.value = beep.freq
        const t0 = start + beep.at
        gain.gain.setValueAtTime(0, t0)
        gain.gain.linearRampToValueAtTime(VOLUME, t0 + 0.01)
        gain.gain.setValueAtTime(VOLUME, t0 + BEEP_LENGTH - 0.03)
        gain.gain.linearRampToValueAtTime(0, t0 + BEEP_LENGTH)
        osc.connect(gain).connect(ctx.destination)
        osc.onended = () => {
          active = active.filter((node) => node !== osc)
          osc.disconnect()
          gain.disconnect()
        }
        osc.start(t0)
        osc.stop(t0 + BEEP_LENGTH)
        active.push(osc)
      }
      return true
    },

    async ring() {
      const mine = ++turn
      const started = await sound.unlock()
      return mine === turn ? started && sound.play() : null
    },

    stop() {
      turn++
      for (const osc of active) {
        try {
          osc.stop()
        } catch {
          // Already stopped.
        }
      }
      active = []
    },
  }
  return sound
}
