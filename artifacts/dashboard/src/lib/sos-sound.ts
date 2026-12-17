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

/** Three short two-tone beeps, about 1.3 s in all. */
const BEEPS: ReadonlyArray<{ at: number; freq: number }> = [
  { at: 0, freq: 880 },
  { at: 0.22, freq: 660 },
  { at: 0.5, freq: 880 },
  { at: 0.72, freq: 660 },
  { at: 1.0, freq: 880 },
]
const BEEP_LENGTH = 0.18
const VOLUME = 0.25

export interface SosSound {
  /** True once audio may play. */
  isUnlocked(): boolean
  /** Create or resume the audio context. Call from a click or key handler. */
  unlock(): Promise<boolean>
  /** Play the alert once; false when audio is still locked or unsupported. */
  play(): boolean
  /** Cut off a tone that is still playing. */
  stop(): void
}

export function createSosSound(): SosSound {
  let ctx: AudioContext | null = null
  let active: OscillatorNode[] = []

  const running = () => ctx !== null && ctx.state === "running"

  return {
    isUnlocked: running,

    async unlock() {
      const Ctor = audioContextCtor()
      if (!Ctor) return false
      try {
        if (!ctx) ctx = new Ctor()
        if (ctx.state !== "running") await ctx.resume()
      } catch {
        return false
      }
      return running()
    },

    play() {
      if (!ctx || !running()) return false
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

    stop() {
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
}
