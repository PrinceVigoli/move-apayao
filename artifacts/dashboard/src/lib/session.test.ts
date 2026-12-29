import "../test-support/render"
import assert from "node:assert/strict"
import { beforeEach, mock, test } from "node:test"
import type * as Session from "./session"
import type { AdminUser } from "./session"

const ana: AdminUser = {
  id: "u1",
  email: "ana@x.ph",
  fullName: "Ana Cruz",
  role: "admin",
  municipality: null,
  canViewWellness: false,
}
const ben: AdminUser = { ...ana, id: "u2", email: "ben@x.ph", fullName: "Ben Uy" }

// One browser: every tab has the same saved account and the same cookie.
let saved = new Map<string, string>()
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  },
})

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const page = (status: number, text: string) => new Response(text, { status, headers: { "content-type": "text/html" } })

type Answer = Response | Promise<Response>
let asked: string[] = []
/** What the server answers to each path; a test changes it to take the server away. */
let answers: Record<string, (init: RequestInit) => Answer> = {}
globalThis.fetch = (async (url: string, init: RequestInit) => {
  const path = String(url).replace("/api/auth/", "")
  asked.push(path)
  return answers[path]!(init)
}) as typeof fetch

const renewed = (token: string) => () => json(200, { accessToken: token, expiresIn: 900 })
const signedIn = (user: AdminUser, token: string) => () => json(200, { user, accessToken: token, expiresIn: 900 })
const noConnection = () => Promise.reject(new TypeError("Failed to fetch"))

let tabs = 0
/** A browser tab of its own: the module with nothing in its memory. */
async function openTab() {
  const url = new URL(`./session.ts?tab=${++tabs}`, import.meta.url).href
  const session = (await import(url)) as typeof Session
  const changes: Array<string | null> = []
  session.onSavedUserChange(() => changes.push(session.getStoredUser()?.email ?? null))
  return { ...session, changes }
}

/** A tab where this person signed in, with a token that is good for 15 minutes. */
async function tabOf(user: AdminUser, token: string) {
  const tab = await openTab()
  answers.login = signedIn(user, token)
  assert.deepEqual(await tab.signIn(user.email, "a long password"), { user, error: null })
  assert.equal(await tab.getAccessToken(), token)
  asked = []
  tab.changes.length = 0
  return tab
}

const minutesPass = (minutes: number) => mock.timers.tick(minutes * 60_000)

/** What `navigator.locks` of a browser does; Node has some too, but only since version 24. */
const useLocks = (locks: unknown) => Object.defineProperty(navigator, "locks", { configurable: true, value: locks })

/** One lock for all tabs: who asks waits until those before have let go. */
function browserLocks() {
  let before: Promise<unknown> = Promise.resolve()
  return {
    request(_name: string, { signal }: { signal: AbortSignal }, whileHeld: () => Promise<unknown>) {
      const givenUp = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
      const mine = Promise.race([before, givenUp]).then(whileHeld)
      before = Promise.allSettled([before, mine])
      return mine
    },
  }
}

beforeEach(() => {
  useLocks(undefined)
  saved = new Map([["moveapayao.admin.user", JSON.stringify(ana)]])
  asked = []
  answers = { refresh: renewed("token-1"), logout: () => new Response(null, { status: 204 }) }
  mock.timers.reset()
  mock.timers.enable({ apis: ["Date", "setTimeout"] })
})

for (const status of [401, 403]) {
  test(`the server refuses to renew the sign-in (${status}): the person is signed out`, async () => {
    const tab = await openTab()
    answers.refresh = () => json(status, { error: "Session expired, please sign in again" })
    assert.equal(await tab.getAccessToken(), null)
    assert.equal(tab.hasSession(), false)
    assert.deepEqual(tab.changes, [null], "the page hears of it")
  })
}

const away: Array<[string, () => Answer]> = [
  ["429 in plain text", () => page(429, "Too many requests")],
  ["500", () => json(500, { error: "Internal server error" })],
  ["502 from the web server in front", () => page(502, "")],
  ["a broken connection", noConnection],
  ["a page instead of an answer", () => page(200, "<!doctype html><title>Wi-Fi sign-in</title>")],
  ["an answer without a token", () => json(200, {})],
]
for (const [name, answer] of away) {
  test(`the server is away (${name}): the person stays, and the next call tries again`, async () => {
    const tab = await openTab()
    answers.refresh = answer
    await assert.rejects(tab.getAccessToken(), /Could not reach the server\./)
    await assert.rejects(tab.getAccessToken(), /Could not reach the server\./)
    assert.deepEqual(tab.getStoredUser(), ana)
    assert.deepEqual(tab.changes, [])

    answers.refresh = renewed("token-2")
    assert.equal(await tab.getAccessToken(), "token-2")
    assert.deepEqual(asked, ["refresh", "refresh", "refresh"])
    assert.deepEqual(tab.getStoredUser(), ana)
  })
}

/** The server takes the question and says nothing, or not before this many seconds. */
const answerAfter = (seconds: number, token = "") => (init: RequestInit) =>
  new Promise<Response>((resolve, reject) => {
    init.signal!.addEventListener("abort", () => reject(init.signal!.reason))
    if (token) setTimeout(() => resolve(renewed(token)()), seconds * 1000)
  })
const noAnswer = answerAfter(Infinity)

test("the first question after a sleep gets lost: it is given up after 12 seconds, for an SOS may be waiting behind it", async () => {
  const tab = await openTab()
  answers.refresh = noAnswer
  const waiting = assert.rejects(tab.getAccessToken(), /Could not reach the server\./)
  mock.timers.tick(12_000)
  await waiting
  assert.deepEqual(tab.getStoredUser(), ana)
  answers.refresh = renewed("token-2")
  assert.equal(await tab.getAccessToken(), "token-2")
})

test("a very slow line: the second question has 45 seconds, or no answer would ever come in time", async () => {
  const tab = await openTab()
  for (const token of ["token-2", "token-3"]) {
    asked = []
    answers.refresh = answerAfter(44, token)
    const first = assert.rejects(tab.getAccessToken())
    mock.timers.tick(12_000)
    await first
    const second = tab.getAccessToken()
    mock.timers.tick(44_000)
    assert.equal(await second, token)
    assert.deepEqual(asked, ["refresh", "refresh"])
    // After an answer the next one starts with 12 seconds again.
    tab.dropAccessToken()
  }
})

test("after a sleep the Wi-Fi is away for a moment: the question after that is still given up after 12 seconds", async () => {
  const tab = await openTab()
  answers.refresh = noConnection
  await assert.rejects(tab.getAccessToken())
  answers.refresh = noAnswer
  const waiting = assert.rejects(tab.getAccessToken(), /Could not reach the server\./)
  mock.timers.tick(12_000)
  await waiting

  // Now the line is known to be slow, also when it breaks once more.
  answers.refresh = noConnection
  await assert.rejects(tab.getAccessToken())
  answers.refresh = answerAfter(44, "token-2")
  const slow = tab.getAccessToken()
  mock.timers.tick(44_000)
  assert.equal(await slow, "token-2")
})

test("many requests at once share one renewal, also when it fails", async () => {
  const tab = await openTab()
  answers.refresh = noConnection
  const failed = await Promise.allSettled([tab.getAccessToken(), tab.getAccessToken(), tab.getAccessToken()])
  assert.deepEqual(failed.map((result) => result.status), ["rejected", "rejected", "rejected"])
  answers.refresh = renewed("token-2")
  assert.deepEqual(await Promise.all([tab.getAccessToken(), tab.getAccessToken()]), ["token-2", "token-2"])
  assert.deepEqual(asked, ["refresh", "refresh"])
})

test("two tabs renew one after the other: else the older of two cookies could stay, and the server takes it for stolen", async () => {
  useLocks(browserLocks())
  const [first, second] = [await openTab(), await openTab()]
  let answer: (response: Response) => void
  answers.refresh = () => new Promise((resolve) => (answer = resolve))
  const both = Promise.all([first.getAccessToken(), second.getAccessToken()])
  await new Promise(setImmediate)
  assert.deepEqual(asked, ["refresh"], "the second one waits for the new cookie")
  answers.refresh = renewed("token-2")
  answer!(renewed("token-1")())
  assert.deepEqual(await both, ["token-1", "token-2"])
  assert.deepEqual(asked, ["refresh", "refresh"])
})

test("a renewal that fails lets the next tab try", async () => {
  useLocks(browserLocks())
  const [first, second] = [await openTab(), await openTab()]
  answers.refresh = () => (asked.length === 1 ? noConnection() : renewed("token-2")())
  const failed = assert.rejects(first.getAccessToken(), /Could not reach the server\./)
  assert.equal(await second.getAccessToken(), "token-2")
  await failed
})

test("minutes without an answer: the tabs never send the same cookie at the same time", async () => {
  useLocks(browserLocks())
  const open = [await openTab(), await openTab(), await openTab()]
  let onTheWay = 0
  let most = 0
  answers.refresh = (init) =>
    new Promise((_, reject) => {
      most = Math.max(most, ++onTheWay)
      init.signal!.addEventListener("abort", () => {
        onTheWay--
        reject(init.signal!.reason)
      })
    })
  for (let second = 0; second < 300; second += 5) {
    for (const tab of open) tab.getAccessToken().catch(() => {})
    await new Promise(setImmediate)
    mock.timers.tick(5_000)
    await new Promise(setImmediate)
  }
  assert.ok(asked.length > 3, String(asked.length))
  assert.equal(most, 1)
})

test("a tab that stands still while it renews holds nobody up for ever, and a browser may refuse locks", async () => {
  const tab = await openTab()
  useLocks({
    request: (_name: string, { signal }: { signal: AbortSignal }) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
  })
  const waiting = tab.getAccessToken()
  await new Promise(setImmediate)
  mock.timers.tick(94_000)
  assert.deepEqual(asked, [])
  mock.timers.tick(1_000)
  assert.equal(await waiting, "token-1")

  tab.dropAccessToken()
  answers.refresh = renewed("token-2")
  useLocks({
    request() {
      throw new DOMException("Refused", "SecurityError")
    },
  })
  assert.equal(await tab.getAccessToken(), "token-2")
})

test("three minutes before its end a new token is asked for, and nobody waits for it: the old one is still good", async () => {
  const tab = await tabOf(ana, "token-1")
  answers.refresh = renewed("token-2")
  minutesPass(11.9)
  assert.equal(await tab.getAccessToken(), "token-1")
  assert.deepEqual(asked, [])
  minutesPass(0.2)
  assert.equal(await tab.getAccessToken(), "token-1")
  await new Promise(setImmediate)
  assert.equal(await tab.getAccessToken(), "token-2")
  assert.deepEqual(asked, ["refresh"])
})

test("a renewal without an answer does not hold up the list of SOS or a button while the old token is good", async () => {
  const tab = await tabOf(ana, "token-1")
  answers.refresh = noAnswer
  minutesPass(12)
  for (let second = 0; second < 170; second += 10) {
    assert.equal(await tab.getAccessToken(), "token-1", `second ${second}`)
    mock.timers.tick(10_000)
    await new Promise(setImmediate)
  }
  // Time for more than one try, and that one gets through.
  assert.ok(asked.length > 2, String(asked.length))
  answers.refresh = renewed("token-2")
  mock.timers.tick(45_000)
  await new Promise(setImmediate)
  assert.equal(await tab.getAccessToken(), "token-2")
})

test("a token lives from the moment it was asked for: after a slow answer it is not used when the server takes it no more", async () => {
  const tab = await openTab()
  answers.refresh = answerAfter(11, "token-1")
  const waiting = tab.getAccessToken()
  mock.timers.tick(11_000)
  assert.equal(await waiting, "token-1")
  answers.refresh = answerAfter(1, "token-2")
  mock.timers.tick(14 * 60_000 + 43_000)
  assert.equal(await tab.getAccessToken(), "token-1", "six seconds before its end")
  mock.timers.tick(2_000)
  assert.equal(await tab.getAccessToken(), "token-2")
})

test("signed out in another tab while the server was away: this tab ends too, though the cookie still works", async () => {
  const first = await tabOf(ana, "token-1")
  const second = await tabOf(ana, "token-2")
  answers.logout = noConnection
  await second.signOut()
  asked = []
  answers.refresh = renewed("token-3")
  assert.equal(await first.getAccessToken(), null)
  assert.deepEqual(asked, [])
  assert.deepEqual(first.changes, [null])
  assert.equal(first.hasSession(), false)
})

test("somebody else signed in in another tab: this tab uses that person's sign-in, never the old token", async () => {
  const first = await tabOf(ana, "token-ana")
  await tabOf(ben, "token-ben")
  answers.refresh = renewed("token-ben-2")
  assert.equal(await first.getAccessToken(), "token-ben-2")
  assert.deepEqual(first.changes, ["ben@x.ph"])
  assert.equal(await first.getAccessToken(), "token-ben-2")
  assert.deepEqual(first.changes, ["ben@x.ph"], "said once")
})

test("somebody else signed in in another tab while this one renews: the renewal is stopped, for its answer would bring back the cookie from before", async () => {
  const tab = await tabOf(ana, "token-ana")
  let stopped = false
  answers.refresh = (init) =>
    new Promise((_, reject) =>
      init.signal!.addEventListener("abort", () => {
        stopped = true
        reject(init.signal!.reason)
      }),
    )
  minutesPass(15)
  const waiting = assert.rejects(tab.getAccessToken())
  tab.followOtherTab()
  assert.deepEqual([stopped, tab.changes], [false, []], "still the same person")
  saved.set("moveapayao.admin.user", JSON.stringify(ben))
  tab.followOtherTab()
  assert.deepEqual([stopped, tab.changes], [true, ["ben@x.ph"]])
  await waiting
  answers.refresh = renewed("token-ben")
  assert.equal(await tab.getAccessToken(), "token-ben")
})

test("a refusal that arrives after another tab signed in does not sign that person out", async () => {
  const first = await openTab()
  let answer: (response: Response) => void
  answers.refresh = () => new Promise((resolve) => (answer = resolve))
  const waiting = assert.rejects(first.getAccessToken())
  await tabOf(ben, "token-ben")
  answer!(json(401, { error: "Session expired, please sign in again" }))
  await waiting
  assert.deepEqual(first.getStoredUser(), ben)
  assert.deepEqual(first.changes, ["ben@x.ph"])
  answers.refresh = renewed("token-ben-2")
  assert.equal(await first.getAccessToken(), "token-ben-2")
})

test("a sign-in waits for the renewal and the sign-out before it, so no old answer replaces it", async () => {
  const tab = await openTab()
  let renew: (response: Response) => void
  let signedOut: (response: Response) => void
  answers.refresh = () => new Promise((resolve) => (renew = resolve))
  answers.logout = () => new Promise((resolve) => (signedOut = resolve))
  answers.login = signedIn(ben, "token-ben")
  const request = assert.rejects(tab.getAccessToken())
  const leaving = tab.signOut()
  const entering = tab.signIn(ben.email, "a long password")
  await new Promise(setImmediate)
  assert.deepEqual(asked, ["refresh"])
  renew!(json(200, { accessToken: "token-ana", expiresIn: 900 }))
  await new Promise(setImmediate)
  assert.deepEqual(asked, ["refresh", "logout"])
  await request
  signedOut!(new Response(null, { status: 204 }))
  await leaving
  assert.deepEqual(await entering, { user: ben, error: null })
  assert.deepEqual(asked, ["refresh", "logout", "login"])
  assert.equal(await tab.getAccessToken(), "token-ben")
  assert.deepEqual(tab.getStoredUser(), ben)
})

test("the line hangs: a sign-out waits 5 seconds for a renewal, so the next person can sign in soon", async () => {
  const tab = await openTab()
  answers.refresh = (init) =>
    new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))
  const request = tab.getAccessToken()
  await new Promise(setImmediate)
  const leaving = tab.signOut()
  await new Promise(setImmediate)
  assert.deepEqual(asked, ["refresh"])
  mock.timers.tick(5_000)
  assert.equal(await request, null)
  await leaving
  assert.deepEqual(asked, ["refresh", "logout"])
})

test("the line hangs: a sign-in waits 5 seconds for a renewal of the person before, then stops it and goes on", async () => {
  const tab = await openTab()
  answers.refresh = noAnswer
  const request = assert.rejects(tab.getAccessToken())
  answers.login = signedIn(ben, "token-ben")
  const entering = tab.signIn(ben.email, "a long password")
  await new Promise(setImmediate)
  assert.deepEqual(asked, ["refresh"])
  mock.timers.tick(5_000)
  assert.deepEqual(await entering, { user: ben, error: null })
  await request
  assert.deepEqual(asked, ["refresh", "login"])
  assert.equal(await tab.getAccessToken(), "token-ben")
  // The line is good again, so the next renewal is a first try: 12 seconds.
  minutesPass(15)
  const lost = assert.rejects(tab.getAccessToken())
  mock.timers.tick(12_000)
  await lost
})

test("after a sign-out no request gets a token until the next sign-in", async () => {
  const tab = await tabOf(ana, "token-1")
  await tab.signOut()
  assert.equal(tab.hasSession(), false)
  assert.equal(await tab.getAccessToken(), null)
  assert.deepEqual(asked, ["logout"])
  answers.login = signedIn(ana, "token-2")
  await tab.signIn(ana.email, "a long password")
  assert.equal(await tab.getAccessToken(), "token-2")
})

test("the server refuses a token that looks good here: the next call asks for a new one", async () => {
  const tab = await tabOf(ana, "token-1")
  tab.dropAccessToken()
  answers.refresh = renewed("token-2")
  assert.equal(await tab.getAccessToken(), "token-2")

  tab.dropAccessToken()
  answers.refresh = () => json(401, { error: "Session expired, please sign in again" })
  assert.equal(await tab.getAccessToken(), null)
  assert.equal(tab.hasSession(), false)
})

const AWAY = "Could not reach the server. Check your connection and try again."
const TOO_MANY = "Too many attempts. Wait a minute and try again."

test("a sign-in that does not work says why, and nobody is saved", async () => {
  saved.clear()
  const cases: Array<[() => Answer, string]> = [
    [() => json(401, { error: "Incorrect email/phone or password" }), "Incorrect email/phone or password"],
    [() => page(429, "Too many requests, please try again later."), TOO_MANY],
    [() => json(500, { error: "Internal server error" }), AWAY],
    [() => page(502, ""), AWAY],
    [() => page(200, "<!doctype html><title>Wi-Fi sign-in</title>"), AWAY],
    [noConnection, AWAY],
    [signedIn({ ...ana, role: "passenger" as AdminUser["role"] }, "token-1"), "This account does not have dashboard access"],
  ]
  for (const [answer, error] of cases) {
    const tab = await openTab()
    answers.login = answer
    assert.deepEqual(await tab.signIn("ana@x.ph", "a long password"), { user: null, error })
    assert.equal(tab.hasSession(), false)
  }
})

test("a forgotten password: the server's answer is the same for everybody, so only a failure has words", async () => {
  const tab = await openTab()
  let sent: unknown
  answers["forgot-password"] = (init) => {
    sent = JSON.parse(String(init.body))
    return json(200, { message: "If that email is registered, a reset link has been sent." })
  }
  assert.equal(await tab.requestPasswordLink("ana@x.ph"), null)
  assert.deepEqual(sent, { email: "ana@x.ph" })

  const failures: Array<[() => Answer, string]> = [
    [() => json(400, { error: "Invalid request" }), "Type the whole email address, for example name@example.com."],
    [() => page(429, "Too many requests, please try again later."), TOO_MANY],
    [() => json(500, { error: "Internal server error" }), AWAY],
    [() => page(502, ""), AWAY],
    [() => page(200, "<!doctype html><title>Wi-Fi sign-in</title>"), AWAY],
    [noConnection, AWAY],
  ]
  for (const [answer, error] of failures) {
    answers["forgot-password"] = answer
    assert.equal(await tab.requestPasswordLink("ana@x.ph"), error)
  }
})

test("a saved account that makes no sense counts as nobody", async () => {
  for (const text of ["", "{", "5", "null", "{}", JSON.stringify({ ...ana, role: "passenger" })]) {
    saved.set("moveapayao.admin.user", text)
    const tab = await openTab()
    assert.equal(tab.getStoredUser(), null, text)
    assert.equal(await tab.getAccessToken(), null, text)
  }
  assert.deepEqual(asked, [])
})
