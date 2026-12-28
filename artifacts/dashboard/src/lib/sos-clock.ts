/**
 * The SOS tick clock with its environment injected, so the worker watchdog
 * is tested without a browser (see `sos-ticker.ts` for the browser wiring).
 *
 * The tick comes from a Web Worker timer (not throttled like page timers in
 * a background tab). A page-timer fallback (`startInterval`) takes over when:
 * - no worker can be started, or it reports an error;
 * - the worker stops ticking at any point: a watchdog is re-armed on every
 *   worker tick and fires after `WATCHDOG_MS` without one;
 * - the page becomes visible again and the last tick is older than that
 *   (a watchdog timer of a hidden tab may itself have been throttled).
 * The worker is left running then: when it ticks again, it was only late (the
 * computer was busy or asleep), and it takes over again. A page timer alone
 * would ask for SOS only about once a minute in a background tab.
 */

export const CLOCK_TICK_MS = 1_000
export const WATCHDOG_MS = 5_000

export interface ClockDeps {
  /** Start the worker timer; returns its stop function, or null when unavailable (or it throws). */
  startWorker(onTick: () => void, onError: () => void): (() => void) | null
  /** Start a page-timer interval; returns its stop function. */
  startInterval(fn: () => void, ms: number): () => void
  /** Run `fn` once after `ms`; returns a cancel function. */
  setTimer(fn: () => void, ms: number): () => void
  now(): number
  /** Call `fn` whenever the page becomes visible; returns an unsubscribe. */
  onVisible(fn: () => void): () => void
}

export interface TickClock {
  stop(): void
  /** "worker" while the worker drives the tick, "fallback" while the page timer does. */
  mode(): "worker" | "fallback" | "stopped"
}

export function startTickClock(onTick: () => void, deps: ClockDeps): TickClock {
  let mode: "worker" | "fallback" | "stopped" = "worker"
  let lastWorkerTick = deps.now()
  let stopWorker: (() => void) | null = null
  let stopInterval: (() => void) | null = null
  let cancelWatchdog: (() => void) | null = null

  const disarm = () => {
    cancelWatchdog?.()
    cancelWatchdog = null
  }

  const switchToFallback = () => {
    if (mode !== "worker") return
    mode = "fallback"
    disarm()
    stopInterval = deps.startInterval(onTick, CLOCK_TICK_MS)
  }

  const arm = () => {
    disarm()
    cancelWatchdog = deps.setTimer(() => {
      cancelWatchdog = null
      if (deps.now() - lastWorkerTick >= WATCHDOG_MS) switchToFallback()
      else arm()
    }, WATCHDOG_MS)
  }

  const onWorkerTick = () => {
    if (mode === "stopped") return
    if (mode === "fallback") {
      stopInterval?.()
      stopInterval = null
      mode = "worker"
    }
    lastWorkerTick = deps.now()
    arm()
    onTick()
  }

  try {
    stopWorker = deps.startWorker(onWorkerTick, switchToFallback)
  } catch {
    stopWorker = null
  }
  if (stopWorker === null) switchToFallback()
  else arm()

  const stopVisibility = deps.onVisible(() => {
    if (mode === "worker" && deps.now() - lastWorkerTick >= WATCHDOG_MS) switchToFallback()
  })

  return {
    mode: () => mode,
    stop() {
      if (mode === "stopped") return
      mode = "stopped"
      disarm()
      stopWorker?.()
      stopInterval?.()
      stopVisibility()
    },
  }
}
