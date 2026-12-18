/**
 * A 1 s clock for the SOS feed, the "not updating" check and the tab-title
 * flash. Background tabs throttle page timers hard (Chrome: about once a
 * minute after 5 minutes hidden), which would delay a 10 s SOS poll. Timers
 * inside a dedicated Web Worker are not throttled that way, so the tick comes
 * from a tiny inline worker, watched by `startTickClock` (`sos-clock.ts`):
 * if the worker can't start, errors (e.g. a CSP without `worker-src blob:`)
 * or stops ticking at any point, it falls back to `window.setInterval`.
 *
 * One clock is shared by every subscriber and stops when the last one leaves.
 */

import { useSyncExternalStore } from "react"
import { CLOCK_TICK_MS, startTickClock, type ClockDeps, type TickClock } from "./sos-clock"

const WORKER_SOURCE = `setInterval(function () { postMessage(0) }, ${CLOCK_TICK_MS})`

type Listener = () => void

const listeners = new Set<Listener>()
let now = Date.now()
let clock: TickClock | null = null

function tick() {
  now = Date.now()
  for (const listener of listeners) listener()
}

const browserDeps: ClockDeps = {
  startWorker(onTick, onError) {
    if (typeof Worker === "undefined" || typeof URL === "undefined" || typeof Blob === "undefined") return null
    const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" }))
    let worker: Worker
    try {
      worker = new Worker(url)
    } catch (error) {
      URL.revokeObjectURL(url)
      throw error
    }
    worker.onmessage = onTick
    worker.onerror = onError
    return () => {
      worker.terminate()
      URL.revokeObjectURL(url)
    }
  },
  startInterval(fn, ms) {
    const id = window.setInterval(fn, ms)
    return () => window.clearInterval(id)
  },
  setTimer(fn, ms) {
    const id = window.setTimeout(fn, ms)
    return () => window.clearTimeout(id)
  },
  now: () => Date.now(),
  onVisible(fn) {
    const handler = () => {
      if (document.visibilityState === "visible") fn()
    }
    document.addEventListener("visibilitychange", handler)
    return () => document.removeEventListener("visibilitychange", handler)
  },
}

function subscribe(listener: Listener): () => void {
  // The value may be from a clock stopped long ago; never start from it.
  now = Date.now()
  listeners.add(listener)
  if (!clock) clock = startTickClock(tick, browserDeps)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && clock) {
      clock.stop()
      clock = null
    }
  }
}

/** `Date.now()`, refreshed every second by the shared SOS clock. */
export function useSosNow(): number {
  return useSyncExternalStore(subscribe, () => now, () => now)
}
