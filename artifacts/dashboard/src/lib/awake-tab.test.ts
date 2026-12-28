import assert from "node:assert/strict"
import test from "node:test"
import { keepTabAwake } from "./awake-tab"

/** As a browser does it: the lock is given a moment later and is held until the promise of the page ends. */
function browserLocks() {
  const held: { name: string; mode: string }[] = []
  return {
    held,
    async request(name: string, options: { mode: "shared" }, whileHeld: () => Promise<void>) {
      await Promise.resolve()
      const lock = { name, mode: options.mode }
      held.push(lock)
      await whileHeld()
      held.splice(held.indexOf(lock), 1)
    },
  }
}
const soon = () => new Promise((resolve) => setTimeout(resolve, 5))

test("the page holds a lock until the bar goes", async () => {
  const locks = browserLocks()
  const letGo = keepTabAwake(locks)
  await soon()
  assert.deepEqual(locks.held.map((lock) => lock.mode), ["shared"], "shared: a second tab must get it too, and not wait for this one")
  await soon()
  assert.equal(locks.held.length, 1)
  letGo()
  await soon()
  assert.deepEqual(locks.held, [])
})

test("two open tabs both stay awake, and closing one leaves the other", async () => {
  const locks = browserLocks()
  const letGoFirst = keepTabAwake(locks)
  const letGoSecond = keepTabAwake(locks)
  await soon()
  assert.equal(new Set(locks.held.map((lock) => lock.name)).size, 1)
  assert.equal(locks.held.length, 2)
  letGoFirst()
  letGoFirst()
  await soon()
  assert.equal(locks.held.length, 1)
  letGoSecond()
})

test("a bar that is gone before the browser gives the lock leaves none behind", async () => {
  const locks = browserLocks()
  keepTabAwake(locks)()
  await soon()
  assert.deepEqual(locks.held, [])
})

test("without locks, or when the browser refuses them, nothing happens and nothing breaks", async () => {
  const unhandled: unknown[] = []
  const note = (reason: unknown) => unhandled.push(reason)
  process.on("unhandledRejection", note)
  keepTabAwake(null)()
  keepTabAwake({ request: () => Promise.reject(new DOMException("no", "SecurityError")) })()
  keepTabAwake({ request: () => { throw new DOMException("no", "SecurityError") } })()
  await soon()
  process.off("unhandledRejection", note)
  assert.deepEqual(unhandled, [])
})
