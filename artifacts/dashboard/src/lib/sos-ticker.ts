/**
 * A 1 s clock for the SOS feed, the "not updating" check and the tab-title
 * flash. Background tabs throttle page timers hard (Chrome: about once a
 * minute after 5 minutes hidden), which would delay a 10 s SOS poll. Timers
 * inside a dedicated Web Worker are not throttled that way, so the tick comes
 * from a tiny inline worker; if a worker can't be created (or errors, e.g. a
 * CSP without `worker-src blob:`), it falls back to `window.setInterval`.
 *
 * One clock is shared by every subscriber and stops when the last one leaves.
 */

import { useSyncExternalStore } from "react"

const TICK_MS = 1_000
const WORKER_SOURCE = `setInterval(function () { postMessage(0) }, ${TICK_MS})`

type Listener = () => void

const listeners = new Set<Listener>()
let now = Date.now()
let stopClock: (() => void) | null = null

function tick() {
  now = Date.now()
  for (const listener of listeners) listener()
}

function startIntervalClock(): () => void {
  const id = window.setInterval(tick, TICK_MS)
  return () => window.clearInterval(id)
}

function startClock(): () => void {
  if (typeof Worker === "undefined" || typeof URL === "undefined" || typeof Blob === "undefined") {
    return startIntervalClock()
  }
  let url: string | null = null
  let worker: Worker | null = null
  let fallback: (() => void) | null = null
  const cleanupWorker = () => {
    worker?.terminate()
    worker = null
    if (url) URL.revokeObjectURL(url)
    url = null
  }
  try {
    url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" }))
    worker = new Worker(url)
    worker.onmessage = tick
    worker.onerror = () => {
      cleanupWorker()
      if (!fallback) fallback = startIntervalClock()
    }
  } catch {
    cleanupWorker()
    fallback = startIntervalClock()
  }
  return () => {
    cleanupWorker()
    fallback?.()
    fallback = null
  }
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener)
  if (!stopClock) stopClock = startClock()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && stopClock) {
      stopClock()
      stopClock = null
    }
  }
}

/** `Date.now()`, refreshed every second by the shared SOS clock. */
export function useSosNow(): number {
  return useSyncExternalStore(subscribe, () => now, () => now)
}
