import assert from "node:assert/strict"
import test from "node:test"
import { CLOCK_TICK_MS, WATCHDOG_MS, startTickClock, type ClockDeps } from "./sos-clock"

/** A fake environment: manual time, timers, a worker we tick by hand, and visibility. */
function fakeEnv(options: { workerAvailable?: boolean } = {}) {
  let time = 0
  let nextId = 1
  const timers = new Map<number, { at: number; fn: () => void; every?: number }>()
  const state = {
    workerTick: null as null | (() => void),
    workerError: null as null | (() => void),
    workerStopped: false,
    intervals: 0,
    visible: [] as Array<() => void>,
  }
  const deps: ClockDeps = {
    startWorker(onTick, onError) {
      if (options.workerAvailable === false) return null
      state.workerTick = onTick
      state.workerError = onError
      return () => {
        state.workerStopped = true
      }
    },
    startInterval(fn, ms) {
      const id = nextId++
      state.intervals += 1
      timers.set(id, { at: time + ms, fn, every: ms })
      return () => {
        timers.delete(id)
        state.intervals -= 1
      }
    },
    setTimer(fn, ms) {
      const id = nextId++
      timers.set(id, { at: time + ms, fn })
      return () => timers.delete(id)
    },
    now: () => time,
    onVisible(fn) {
      state.visible.push(fn)
      return () => {
        state.visible = state.visible.filter((f) => f !== fn)
      }
    },
  }
  /** Advance time, firing due timers in order. `workerEvery` ticks the worker on that period. */
  function advance(ms: number, workerEvery?: number) {
    const end = time + ms
    let nextWorker = workerEvery ? time + workerEvery : Infinity
    for (;;) {
      const due = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      const nextTimer = due ? due[1].at : Infinity
      const next = Math.min(nextTimer, nextWorker)
      if (next > end) break
      time = next
      if (next === nextWorker) {
        state.workerTick?.()
        nextWorker += workerEvery!
        continue
      }
      const [id, timer] = due!
      if (timer.every) timer.at += timer.every
      else timers.delete(id)
      timer.fn()
    }
    time = end
  }
  return { deps, state, advance, setTime: (t: number) => (time = t) }
}

test("a healthy worker keeps the clock on the worker", () => {
  const env = fakeEnv()
  let ticks = 0
  const clock = startTickClock(() => ticks++, env.deps)
  env.advance(60_000, CLOCK_TICK_MS)
  assert.equal(clock.mode(), "worker")
  assert.equal(ticks, 60)
  assert.equal(env.state.intervals, 0)
  clock.stop()
})

test("a worker that never ticks falls back after the watchdog", () => {
  const env = fakeEnv()
  let ticks = 0
  const clock = startTickClock(() => ticks++, env.deps)
  env.advance(WATCHDOG_MS - 1)
  assert.equal(clock.mode(), "worker")
  env.advance(1)
  assert.equal(clock.mode(), "fallback")
  env.advance(3_000)
  assert.equal(ticks, 3, "the page timer now ticks")
  assert.equal(env.state.workerStopped, false, "it may only be late")
  clock.stop()
  assert.equal(env.state.workerStopped, true)
})

test("a stall AFTER startup also switches to the fallback", () => {
  const env = fakeEnv()
  let ticks = 0
  const clock = startTickClock(() => ticks++, env.deps)
  env.advance(30_000, CLOCK_TICK_MS) // 30 healthy ticks
  assert.equal(clock.mode(), "worker")
  env.advance(WATCHDOG_MS - 1) // the worker goes silent
  assert.equal(clock.mode(), "worker", "not yet: under the threshold")
  env.advance(1)
  assert.equal(clock.mode(), "fallback")
  assert.equal(env.state.intervals, 1)
  const before = ticks
  env.advance(2_000)
  assert.equal(ticks, before + 2)
  clock.stop()
  assert.equal(env.state.intervals, 0)
  env.state.workerTick?.()
  assert.equal(ticks, before + 2, "a message that was still on its way")
})

test("a worker that was only late takes over again: page timers sleep in a background tab", () => {
  const env = fakeEnv()
  let ticks = 0
  const clock = startTickClock(() => ticks++, env.deps)
  env.advance(10_000, CLOCK_TICK_MS)
  env.advance(20_000) // the computer was busy or asleep
  assert.equal(clock.mode(), "fallback")
  const before = ticks
  env.advance(30_000, CLOCK_TICK_MS)
  assert.equal(clock.mode(), "worker")
  assert.equal(env.state.intervals, 0, "never two at once")
  assert.equal(ticks, before + 30)
  // And it is watched again.
  env.advance(WATCHDOG_MS)
  assert.equal(clock.mode(), "fallback")
  clock.stop()
})

test("on becoming visible, an old last tick switches to the fallback", () => {
  const env = fakeEnv()
  const clock = startTickClock(() => {}, env.deps)
  env.advance(3_000, CLOCK_TICK_MS)
  // The tab was hidden: no worker tick and the watchdog timer itself throttled.
  env.setTime(3_000 + 60_000)
  env.state.visible.forEach((fn) => fn())
  assert.equal(clock.mode(), "fallback")
  clock.stop()
})

test("visible with a recent tick stays on the worker", () => {
  const env = fakeEnv()
  const clock = startTickClock(() => {}, env.deps)
  env.advance(3_000, CLOCK_TICK_MS)
  env.state.visible.forEach((fn) => fn())
  assert.equal(clock.mode(), "worker")
  clock.stop()
})

test("no worker, or a worker error, uses the fallback at once", () => {
  const none = fakeEnv({ workerAvailable: false })
  assert.equal(startTickClock(() => {}, none.deps).mode(), "fallback")

  const erroring = fakeEnv()
  const clock = startTickClock(() => {}, erroring.deps)
  erroring.state.workerError?.()
  assert.equal(clock.mode(), "fallback")
  assert.equal(erroring.state.intervals, 1)
  erroring.state.workerError?.()
  assert.equal(erroring.state.intervals, 1, "switching is idempotent")
  clock.stop()
  assert.equal(clock.mode(), "stopped")
})
