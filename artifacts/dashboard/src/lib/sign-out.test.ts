import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runSignOut } from "./sign-out"

// Final review D-I1: nothing may re-mint a session or refill the cache while
// the logout request is in flight.
function recorder(opts: { cancelFails?: boolean } = {}) {
  const calls: string[] = []
  return {
    calls,
    steps: {
      blockRefresh: () => void calls.push("blockRefresh"),
      cancelQueries: async () => {
        calls.push("cancelQueries")
        if (opts.cancelFails) throw new Error("cancelled")
      },
      clearCache: () => void calls.push("clearCache"),
      dropUser: () => void calls.push("dropUser"),
      logout: async () => void calls.push("logout"),
    },
  }
}

test("sign-out blocks refresh, stops polls and clears the cache before logout", async () => {
  const r = recorder()
  await runSignOut(r.steps)
  assert.deepEqual(r.calls, ["blockRefresh", "cancelQueries", "clearCache", "dropUser", "logout"])
})

test("a failed cancel never stops the sign-out", async () => {
  const r = recorder({ cancelFails: true })
  await runSignOut(r.steps)
  assert.deepEqual(r.calls, ["blockRefresh", "cancelQueries", "clearCache", "dropUser", "logout"])
})

test("wiring: the auth context uses runSignOut; the session blocks refresh until the next sign-in", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8")
  const auth = read("./auth-context.tsx")
  assert.match(auth, /await runSignOut\(\{\s*blockRefresh: blockRefreshForSignOut/)
  const session = read("./session.ts")
  assert.match(session, /export async function getAccessToken\(\)[^{]*\{\s*if \(signingOut\) return null/)
  assert.match(session, /if \(signingOut\) return null\s*persist\(data\)/)
  assert.match(session, /error: string \| null \}> \{\s*signingOut = false/)
  assert.match(session, /blockRefreshForSignOut\(\)\s*if \(refreshPromise\) await refreshPromise/)
})
