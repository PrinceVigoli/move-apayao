import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import { afterEach, beforeEach, mock, test } from "node:test"
import { act, createElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { User } from "@workspace/api-client-react"
import { canSwitchAccount, switchedOffLabel } from "./office-accounts"

const ROLES = ["passenger", "driver", "admin", "municipal_admin", "superadmin", "developer"]

test("only a superadmin switches accounts, only those of admins, never the own one", () => {
  const boss = { id: "boss", role: "superadmin" }
  assert.deepEqual(ROLES.filter((role) => canSwitchAccount(boss, { id: "x", role })), ["admin", "municipal_admin"])
  for (const role of ROLES.filter((one) => one !== "superadmin")) {
    assert.equal(canSwitchAccount({ id: "y", role }, { id: "x", role: "admin" }), false, role)
  }
  assert.equal(canSwitchAccount(boss, { id: "boss", role: "admin" }), false)
  assert.equal(canSwitchAccount(null, { id: "x", role: "admin" }), false)
})

test("the badge tells an office account from one that its owner switched off in the app", () => {
  assert.deepEqual(ROLES.map(switchedOffLabel), [
    "Switched off by this person", "Switched off by this person", "Switched off", "Switched off", "Switched off", "Switched off",
  ])
})

// --- the page Users, with a server ---

const user = (id: string, fullName: string | null, role: string, over: Partial<User> = {}): User =>
  ({ id, fullName, role, email: `${id}@x.ph`, phone: null, municipality: null, isActive: true, createdAt: "2026-12-20T17:00:00Z", ...over }) as User

let users: User[]
let saved: User
let sent: string[]
let list: (role: string | null) => Response | Promise<Response>
let answer: (id: string, active: boolean, signal: AbortSignal) => Response | Promise<Response>
/** A server that takes the question and says nothing. */
const never = (signal: AbortSignal) =>
  new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))))
let client: QueryClient
let opened: Array<() => Promise<void>>
const works = (id: string, active: boolean) => {
  users = users.map((one) => (one.id === id ? { ...one, isActive: active } : one))
  return Response.json({ user: { id, isActive: active } })
}
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  if (url === "/api/auth/refresh") return Response.json({ accessToken: "token", expiresIn: 900 })
  if (url === "/api/auth/profile") return Response.json({ user: saved })
  if (url.startsWith("/api/auth/users")) return list(new URL(url, "https://x").searchParams.get("role"))
  if (url === "/api/auth/admins") return never(init!.signal!)
  const id = /^\/api\/admin\/users\/(\w+)\/access$/.exec(url)![1]!
  assert.equal(init?.method, "PATCH")
  const { active } = JSON.parse(String(init!.body)) as { active: boolean }
  sent.push(`${id} ${active}`)
  return answer(id, active, init!.signal!)
}) as typeof fetch

beforeEach(() => {
  users = [
    user("rosa", "Rosa Tamayo", "admin"),
    user("nilo", "Nilo Bariuan", "municipal_admin", { municipality: "Luna", isActive: false }),
    user("wilma", "Wilma Accad", "driver", { isActive: false }),
    user("boss", "Ana Cruz", "superadmin"),
  ]
  sent = []
  opened = []
  list = (role) => Response.json({ users: users.filter((one) => !role || one.role === role), limit: 100, offset: 0 })
  answer = works
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
})
afterEach(async () => {
  for (const end of opened.reverse()) await end()
  client.clear()
})

/** What is waited for now is given up. */
async function giveUp(wait: () => Promise<void>) {
  mock.timers.enable({ apis: ["setTimeout"] })
  await wait()
  await act(async () => mock.timers.tick(20_000))
  mock.timers.reset()
}
const settle = () => act(async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 1)) })
type Element = ReturnType<typeof elementsIn>[number]

async function openPage(role = "superadmin") {
  saved = user("boss", "Ana Cruz", role)
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => (key === "moveapayao.admin.user" ? JSON.stringify(saved) : null), setItem() {}, removeItem() {} },
  })
  const { AuthProvider } = await import("./auth-context")
  const { default: Users } = await import("../pages/users")
  const { OfficeAccountSwitch } = await import("../components/office-account-switch")
  const { useToast } = await import("../hooks/use-toast")
  const { NotUpToDate } = await import("../components/query-state")
  const around = (node: ReactNode) => createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, node))
  const view = await run(() => Users(), around)
  const messages = await run(() => {
    const [message] = useToast().toasts
    return createElement("p", null, message?.title, " / ", message?.description)
  })
  opened.push(view.end, messages.end)
  await settle()

  const row = (name: string) => elementsIn(view.tree()).find((element) => element.key !== null && textOf(element).includes(name))!
  const trouble = () =>
    elementsIn(view.tree())
      .flatMap((element) => (element.type === NotUpToDate ? elementsIn(NotUpToDate(element.props as never)) : [element]))
      .find((element) => element.props.onRetry !== undefined)
  return {
    message: () => textOf(messages.tree()),
    trouble: () => String(trouble()?.props.title),
    tryAgain: () => act(async () => void (trouble()!.props.onRetry as () => unknown)()),
    row: (name: string) => textOf(row(name)),
    /** The line below the list. */
    count: () => textOf(elementsIn(view.tree()).find((element) => element.props.footer !== undefined)!.props.footer as ReactNode),
    /** The filter: "all" or one role. */
    async chooseRole(role: string) {
      const above = elementsIn(view.tree()).flatMap((element) => elementsIn(element.props.actions as ReactNode))
      const filter = above.find((element) => element.props.onValueChange !== undefined && ["all", ...ROLES].includes(String(element.props.value)))!
      await act(async () => (filter.props.onValueChange as (value: string) => void)(role))
      await settle()
    },
    /** The form for a new admin. */
    form: () => textOf(elementsIn(view.tree()).find((element) => element.type === "form")),
    fill: (values: Record<string, string>) =>
      act(async () => {
        for (const [id, value] of Object.entries(values)) {
          const field = elementsIn(view.tree()).find((element) => element.props.id === id)!
          ;(field.props.onChange as (event: unknown) => void)({ target: { value } })
        }
      }),
    submit: () =>
      act(async () => {
        const form = elementsIn(view.tree()).find((element) => element.type === "form")!
        void (form.props.onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} })
      }),
    /** The switch in a person's row, with its own state. */
    async account(name: string) {
      const props = () => elementsIn(row(name)).find((element) => element.type === OfficeAccountSwitch)?.props as Parameters<typeof OfficeAccountSwitch>[0] | undefined
      if (!props()) return null
      const part = await run(() => OfficeAccountSwitch(props()!), around)
      opened.push(part.end)
      const find = (match: (element: Element) => boolean) => elementsIn(part.tree()).find(match)
      const press = (element: Element) =>
        act(async () => (element.props.onClick as (event: unknown) => void)({ preventDefault() {}, currentTarget: null }))
      const dialog = () => elementsIn(part.tree()).find((element) => element.props.onOpenChange !== undefined)!
      const confirm = () => elementsIn(dialog()).filter((element) => element.props.onClick !== undefined).at(-1)!
      return {
        button: () => textOf(find((element) => element.props.onClick !== undefined)),
        press: () => press(find((element) => element.props.onClick !== undefined)!),
        question: () => (dialog().props.open === true ? textOf(dialog()) : null),
        confirm,
        pressConfirm: () => press(confirm()),
        goBack: () => act(async () => (dialog().props.onOpenChange as (open: boolean) => void)(false)),
      }
    },
  }
}

test("switching off asks first; then the row changes and the account can be switched on again", async () => {
  const page = await openPage()
  assert.match(page.row("Rosa Tamayo"), /Active/)
  let rosa = (await page.account("Rosa Tamayo"))!
  assert.equal(rosa.button(), "Switch off the account of Rosa Tamayo")
  assert.equal(rosa.question(), null)
  await rosa.press()
  assert.match(rosa.question()!, /Switch off the account of Rosa Tamayo\?/)
  assert.match(rosa.question()!, /This person is signed out at once, can't sign in any more and gets no email for an SOS\. If this person has taken an SOS, it rings again for the others\. You can switch the account on again\./)
  await rosa.goBack()
  assert.deepEqual([rosa.question(), sent], [null, []])

  await rosa.press()
  await rosa.pressConfirm()
  await settle()
  assert.deepEqual(sent, ["rosa false"])
  assert.equal(rosa.question(), null)
  assert.match(page.row("Rosa Tamayo"), /Switched off/)
  assert.match(page.message(), /The account of Rosa Tamayo is switched off/)
  await rosa.press()
  assert.deepEqual(sent, ["rosa false"], "the second press of somebody who presses twice does not switch it on again")

  rosa = (await page.account("Rosa Tamayo"))!
  assert.equal(rosa.button(), "Switch on again the account of Rosa Tamayo")
  await rosa.press()
  await settle()
  assert.deepEqual(sent, ["rosa false", "rosa true"], "no question for this")
  assert.match(page.row("Rosa Tamayo"), /Active/)
  assert.match(page.message(), /The account of Rosa Tamayo is switched on again/)
})

test("the row changes with the answer, also when the list can't be read again", async () => {
  const page = await openPage()
  const rosa = (await page.account("Rosa Tamayo"))!
  await rosa.press()
  list = () => Promise.reject(new TypeError("Failed to fetch"))
  await rosa.pressConfirm()
  await settle()
  assert.match(page.row("Rosa Tamayo"), /Switched off/)
  assert.match(page.trouble(), /The list is not up to date/)
})

test("the account was switched off, but the answer got lost: the row shows what the server has", async () => {
  const page = await openPage()
  const rosa = (await page.account("Rosa Tamayo"))!
  await rosa.press()
  answer = (id, active) => {
    works(id, active)
    return Promise.reject(new TypeError("Failed to fetch"))
  }
  await rosa.pressConfirm()
  await settle()
  assert.match(rosa.question()!, /The server did not answer\. Check your connection and try again\./)
  assert.match(page.row("Rosa Tamayo"), /Switched off/)
})

test("a list that is not there says so, also while it is asked for again", async () => {
  list = () => new Response("", { status: 502 })
  const page = await openPage()
  assert.match(page.trouble(), /The accounts could not be loaded/)
  let arrive = (_: Response) => {}
  list = () => new Promise((resolve) => (arrive = resolve))
  await page.tryAgain()
  await settle()
  assert.match(page.trouble(), /The accounts could not be loaded/)
  await act(async () => arrive(Response.json({ users, limit: 100, offset: 0 })))
  await settle()
  assert.equal(page.trouble(), "undefined")
  assert.match(page.row("Rosa Tamayo"), /Active/)
})

test("an office account that is older than the newest 100 accounts is found by its role, and can be switched off", async () => {
  users = [...Array.from({ length: 100 }, (_, i) => user(`p${i}`, `Passenger ${i}`, "passenger")), ...users]
  list = (role) => Response.json({ users: users.filter((one) => !role || one.role === role).slice(0, 100), limit: 100, offset: 0 })
  const page = await openPage()
  assert.match(page.count(), /100 accounts\. Only the newest 100 accounts are in this list\. Choose a role to find older ones\./)
  assert.equal(page.row("Rosa Tamayo"), "")

  await page.chooseRole("admin")
  assert.match(page.row("Rosa Tamayo"), /Active/)
  assert.equal(page.count().trim(), "1 account.")
  const rosa = (await page.account("Rosa Tamayo"))!
  await rosa.press()
  await rosa.pressConfirm()
  await settle()
  assert.match(page.row("Rosa Tamayo"), /Switched off/)
})

test("what went wrong stands in the question; pressed twice it is sent once", async () => {
  const page = await openPage()
  const rosa = (await page.account("Rosa Tamayo"))!
  await rosa.press()
  let arrive = (_: Response) => {}
  answer = () => new Promise((resolve) => (arrive = resolve))
  const again = rosa.confirm()
  await rosa.pressConfirm()
  await act(async () => (again.props.onClick as (event: unknown) => void)({ preventDefault() {} }))
  assert.match(rosa.question()!, /Switching off…/)
  await rosa.goBack()
  assert.notEqual(rosa.question(), null, "it stays open until the answer is here")
  await act(async () => arrive(new Response("Too many requests", { status: 502 })))
  await settle()
  assert.deepEqual(sent, ["rosa false"])
  assert.match(rosa.question()!, /The server has a problem\. Try again in a moment\./)

  answer = (_id, _active, signal) => never(signal)
  await giveUp(rosa.pressConfirm)
  assert.match(rosa.question()!, /The server did not answer\. Check your connection and try again\./)
  answer = works
  await rosa.pressConfirm()
  await settle()
  assert.equal(rosa.question(), null)
})

test("switching on again: a refusal is told in a message, in the server's words", async () => {
  const page = await openPage()
  const nilo = (await page.account("Nilo Bariuan"))!
  answer = () => Response.json({ error: "This account was deleted. It can't be switched on again.", code: "ACCOUNT_DELETED" }, { status: 409 })
  await nilo.press()
  await settle()
  assert.deepEqual(sent, ["nilo true"])
  assert.match(page.message(), /This account was deleted\. It can't be switched on again\./)
  assert.equal(nilo.button(), "Switch on again the account of Nilo Bariuan")
})

test("switching on again: when only the answer gets lost, the message does not say the opposite of the row", async () => {
  const page = await openPage()
  const nilo = (await page.account("Nilo Bariuan"))!
  answer = (id, active) => {
    works(id, active)
    return Promise.reject(new TypeError("Failed to fetch"))
  }
  await nilo.press()
  await settle()
  assert.equal(page.message(), "It is not sure that the account of Nilo Bariuan was switched on / The server did not answer. Check your connection and try again.")
  assert.match(page.row("Nilo Bariuan"), /Active/)
})

test("a new admin: a server that does not answer is given up, and what was typed stays", async () => {
  const page = await openPage()
  const typed = { "admin-name": "Carlo Bangayan", "admin-email": "carlo@x.ph", "admin-password": "a long password", "admin-confirm-password": "a long password" }
  await page.fill(typed)
  await giveUp(async () => {
    await page.submit()
    assert.match(page.form(), /Creating…/)
  })
  // Made with another email because the first one "already exists", there would be two.
  assert.match(page.form(), /It is not sure that the account was made\. Close this window and look for the email in the list before you press again\./)
  assert.match(page.form(), /Create admin/)
})

test("the list: who is switched off and by whom, and no button where none belongs", async () => {
  const page = await openPage()
  assert.match(page.row("Nilo Bariuan"), /Switched off(?! by)/)
  assert.match(page.row("Wilma Accad"), /Switched off by this person/)
  assert.match(page.row("Rosa Tamayo"), /21 Dec 2026/, "Manila time")
  assert.equal(await page.account("Wilma Accad"), null)
  assert.equal(await page.account("Ana Cruz"), null, "the own account")
  const admin = await openPage("admin")
  assert.equal(await admin.account("Rosa Tamayo"), null)
})
