import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import { act, createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Router } from "wouter"

const ANSWER =
  "If this email belongs to an account, a link is on its way. Look in your inbox and in Spam. The link works for one hour. If you get more than one email, only the newest link works."

let sent: string[]
let answer: () => Response | Promise<Response>
const taken = () => Response.json({ message: "If that email is registered, a reset link has been sent." })
globalThis.fetch = (async (url: string, init: RequestInit) => {
  assert.equal(url, "/api/auth/forgot-password")
  sent.push((JSON.parse(String(init.body)) as { email: string }).email)
  return answer()
}) as typeof fetch
beforeEach(() => {
  sent = []
  answer = taken
})

type Handler = (event: unknown) => void
async function openForm(typedBefore = "") {
  const { ForgotPassword } = await import("../components/forgot-password")
  let back = 0
  const view = await run(() => ForgotPassword({ typedBefore, onBack: () => void back++ }))
  const find = (match: (element: ReturnType<typeof elementsIn>[number]) => boolean) => elementsIn(view.tree()).find(match)
  const press = (handler: unknown, event: unknown = {}) => act(async () => (handler as Handler)(event))
  return {
    text: () => textOf(view.tree()),
    field: () => find((element) => element.props.id === "forgot-email"),
    alert: () => find((element) => element.props.role === "alert"),
    status: () => find((element) => element.props.role === "status"),
    submit: () => find((element) => element.type === "form")!.props.onSubmit as Handler,
    async type(value: string) {
      await press(this.field()!.props.onChange, { target: { value } })
    },
    async send() {
      await press(this.submit(), { preventDefault() {} })
    },
    async goBack() {
      await press(find((element) => textOf(element) === "Back to sign in" && element.props.onClick !== undefined)!.props.onClick)
      return back
    },
  }
}

test("every address gets the same answer, and then only the way back is left", async () => {
  for (const email of ["ana@x.ph", "nobody@x.ph"]) {
    const form = await openForm()
    await form.type(` ${email} `)
    await form.send()
    assert.equal(textOf(form.status()), ANSWER)
    assert.equal(form.field(), undefined)
    assert.equal(await form.goBack(), 1)
  }
  assert.deepEqual(sent, ["ana@x.ph", "nobody@x.ph"])
})

test("an email address from the sign-in form is there already, a phone number is not taken over", async () => {
  assert.equal((await openForm(" ana@x.ph ")).field()!.props.value, "ana@x.ph")
  assert.equal((await openForm("0917 123 4567")).field()!.props.value, "")
})

test("what went wrong is said next to the button; the address stays, and the next try can work", async () => {
  const form = await openForm()
  await form.type("ana@x.ph")
  for (const [failure, words] of [
    [() => new Response("Too many requests, please try again later.", { status: 429 }), "Too many attempts. Wait a minute and try again."],
    [() => new Response("", { status: 502 }), "Could not reach the server. Check your connection and try again."],
    [() => Promise.reject(new TypeError("Failed to fetch")), "Could not reach the server. Check your connection and try again."],
  ] as const) {
    answer = failure
    await form.send()
    assert.equal(textOf(form.alert()), words)
    assert.equal(form.field()!.props.value, "ana@x.ph")
    assert.equal(form.field()!.props["aria-describedby"], form.alert()!.props.id)
    assert.equal(form.status(), undefined)
  }
  answer = taken
  await form.send()
  assert.equal(form.alert(), undefined)
  assert.equal(textOf(form.status()), ANSWER)
})

test("pressed twice, or Enter while it is sent: one email", async () => {
  const form = await openForm("ana@x.ph")
  let arrive: (response: Response) => void
  answer = () => new Promise((resolve) => (arrive = resolve))
  const submit = form.submit()
  const event = { preventDefault() {} }
  await act(async () => {
    submit(event)
    submit(event)
  })
  assert.match(form.text(), /Sending…/)
  await form.send()
  await act(async () => arrive(taken()))
  assert.deepEqual(sent, ["ana@x.ph"])
  assert.equal(textOf(form.status()), ANSWER)
})

test("the sign-in page: the link to it, and that this computer can't ring yet", async () => {
  const { default: Login } = await import("../pages/login")
  const { AuthProvider } = await import("./auth-context")
  const client = new QueryClient()
  const html = renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(AuthProvider, null, createElement(Router, { ssrPath: "/login" }, createElement(Login))),
    ),
  ).replaceAll("&#x27;", "'")
  assert.match(html, /<button[^>]*type="button"[^>]*>Forgot your password\?<\/button>/)
  assert.match(html, /<svg[^>]*aria-hidden="true"[^>]*>.*<\/svg>This computer can't ring for an SOS until somebody signs in\./)
  assert.ok(html.indexOf("can't ring") > html.indexOf("</form>"), "at the bottom")
  assert.equal(html.split("<h1").length - 1, 1)
})
