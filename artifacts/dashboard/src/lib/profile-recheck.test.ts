import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runProfileRecheck } from "./profile-recheck"
import type { AdminUser } from "./session"

// Gap 6: a wellness grant or revoke reaches an open tab without a reload.
const cachedUser: AdminUser = {
  id: "u1",
  email: "ana@x.ph",
  fullName: "Ana Cruz",
  role: "admin",
  municipality: null,
  canViewWellness: false,
}

function recorder(opts: {
  fetched: AdminUser | null | undefined
  stored?: AdminUser | null
  /** What the stored user is once the request returns (a sign-out or account switch meanwhile). */
  storedAfter?: AdminUser | null
}) {
  const calls: string[] = []
  let stored: AdminUser | null = opts.stored === undefined ? cachedUser : opts.stored
  const applied: AdminUser[] = []
  return {
    calls,
    applied,
    steps: {
      hasSession: () => stored !== null,
      getStoredUser: () => stored,
      fetchCurrentUser: async () => {
        calls.push("fetch")
        if (opts.storedAfter !== undefined) stored = opts.storedAfter
        return opts.fetched
      },
      signOut: async () => void calls.push("signOut"),
      clearCache: () => void calls.push("clearCache"),
      applyUser: (user: AdminUser) => {
        calls.push("apply")
        applied.push(user)
      },
    },
  }
}

test("a granted wellness access is applied, after the cache is cleared", async () => {
  const granted = { ...cachedUser, canViewWellness: true }
  const r = recorder({ fetched: granted })
  assert.equal(await runProfileRecheck(r.steps), "updated")
  assert.deepEqual(r.calls, ["fetch", "clearCache", "apply"])
  assert.deepEqual(r.applied, [granted])
})

test("a revoked wellness access is applied, after the cache is cleared", async () => {
  const r = recorder({ stored: { ...cachedUser, canViewWellness: true }, fetched: cachedUser })
  assert.equal(await runProfileRecheck(r.steps), "updated")
  assert.deepEqual(r.calls, ["fetch", "clearCache", "apply"])
  assert.deepEqual(r.applied, [cachedUser])
})

test("a changed name is applied without clearing the cache", async () => {
  const r = recorder({ fetched: { ...cachedUser, fullName: "Ana C. Cruz" } })
  assert.equal(await runProfileRecheck(r.steps), "updated")
  assert.deepEqual(r.calls, ["fetch", "apply"])
})

test("an unchanged profile is neither stored nor re-rendered", async () => {
  const r = recorder({ fetched: { ...cachedUser } })
  assert.equal(await runProfileRecheck(r.steps), "unchanged")
  assert.deepEqual(r.calls, ["fetch"])
})

test("a transient or offline error keeps the cached user", async () => {
  const r = recorder({ fetched: undefined })
  assert.equal(await runProfileRecheck(r.steps), "kept")
  assert.deepEqual(r.calls, ["fetch"])
})

test("an ended session or lost dashboard access signs out", async () => {
  const r = recorder({ fetched: null })
  assert.equal(await runProfileRecheck(r.steps), "signed-out")
  assert.deepEqual(r.calls, ["fetch", "signOut"])
})

test("without a session nothing is requested", async () => {
  const r = recorder({ stored: null, fetched: cachedUser })
  assert.equal(await runProfileRecheck(r.steps), "no-session")
  assert.deepEqual(r.calls, [])
})

test("a session gone during the request signs this tab out and is never undone", async () => {
  // A failed refresh clears the stored session before the 401 comes back, and
  // a sign-out in another tab clears it too: either way this tab signs out
  // rather than keep showing the dashboard, and the user is never re-applied.
  for (const fetched of [{ ...cachedUser, canViewWellness: true }, null, undefined]) {
    const r = recorder({ fetched, storedAfter: null })
    assert.equal(await runProfileRecheck(r.steps), "signed-out")
    assert.deepEqual(r.calls, ["fetch", "signOut"], String(fetched))
    assert.deepEqual(r.applied, [])
  }
})

test("another account signed in during the request is never overwritten", async () => {
  const other: AdminUser = { ...cachedUser, id: "u2", email: "ben@x.ph" }
  const r = recorder({ fetched: { ...cachedUser, canViewWellness: true }, storedAfter: other })
  assert.equal(await runProfileRecheck(r.steps), "stale")
  assert.deepEqual(r.calls, ["fetch"])
})

test("wiring: the auth context re-checks the profile when the tab comes back into view, throttled", () => {
  const auth = readFileSync(new URL("./auth-context.tsx", import.meta.url), "utf8")
  assert.match(auth, /await runProfileRecheck\(\{/)
  assert.match(auth, /if \(!shouldRecheckProfile\(lastProfileReadAt\.current, now\)\) return/)
  assert.match(auth, /window\.addEventListener\("focus", onVisible\)/)
  assert.match(auth, /document\.addEventListener\("visibilitychange", onVisible\)/)
  assert.match(auth, /window\.removeEventListener\("focus", onVisible\)/)
  assert.match(auth, /document\.removeEventListener\("visibilitychange", onVisible\)/)
  assert.match(auth, /document\.visibilityState === "visible"/)
})
