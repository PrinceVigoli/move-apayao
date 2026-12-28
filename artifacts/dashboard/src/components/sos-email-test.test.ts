import { elementsIn, textOf } from "../test-support/render"
import { run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, type ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query"

type CardProps = Parameters<(typeof import("./sos-email-test"))["SosEmailTestCard"]>[0]

/** The card in one state: its words, what a screen reader is told, and its button. */
async function card(over: Partial<CardProps> = {}) {
  const { SosEmailTestCard } = await import("./sos-email-test")
  const props: CardProps = { address: "rosa@example.ph", sending: false, sent: false, error: null, onSend: () => {}, ...over }
  const html = renderToStaticMarkup(createElement(SosEmailTestCard, props)).replaceAll("&#x27;", "'")
  const button = elementsIn(SosEmailTestCard(props)).find((element) => "onClick" in element.props)!
  return {
    text: html.replace(/<[^>]+>/g, ""),
    result: /role="status"[^>]*>([^<]*)</.exec(html)?.[1],
    button: textOf(button),
    buttonProps: button.props,
    press: () => (button.props.onClick as (() => void) | undefined)?.(),
  }
}

test("the card says who gets the e-mail and which address is yours", async () => {
  const { text, button, result } = await card()
  assert.match(text, /^The e-mail for an SOS/)
  assert.ok(
    text.includes(
      "When a driver presses SOS, an e-mail goes to every admin of the province and of the driver's town. This one is yours: rosa@example.ph.",
    ),
  )
  assert.equal(button, "Send me a test")
  assert.equal(result, "")
  assert.doesNotMatch((await card({ address: null })).text, /This one is yours|null/)
})

test("one press sends one e-mail: while it is on its way the button is busy, and keeps the focus", async () => {
  let sent = 0
  const onSend = () => void sent++
  ;(await card({ onSend })).press()
  assert.equal(sent, 1)
  const busy = await card({ onSend, sending: true })
  busy.press()
  assert.equal(sent, 1)
  assert.equal(busy.button, "Sending…")
  assert.equal(busy.buttonProps["aria-disabled"], true)
  assert.equal(busy.buttonProps.disabled, undefined, "a button that is switched off loses the focus")
})

test("after it the card says where to look, or why no e-mail came", async () => {
  assert.equal((await card({ sent: true })).result, "Sent. Look in your inbox and in Spam.")

  const answers: [error: unknown, words: string][] = [
    [{ status: 503, data: { error: "The server can't send e-mails yet.", code: "SOS_EMAIL_NOT_SET_UP" } }, "The server can't send e-mails yet."],
    [{ status: 502, data: { error: "The e-mail could not be sent. Try again in a minute.", code: "SOS_EMAIL_FAILED" } }, "The e-mail could not be sent. Try again in a minute."],
    [{ status: 429, data: "Too many requests, please try again later." }, "Too many tries. Wait a minute and try again."],
    [new TypeError("Failed to fetch"), "The server did not answer. Check your connection and try again."],
    [{ status: 502, data: "<html>Bad Gateway</html>" }, "The e-mail could not be sent. Try again in a minute."],
    [{ status: 500, data: { error: "relation \"users\" does not exist" } }, "The e-mail could not be sent. Try again in a minute."],
  ]
  for (const [error, words] of answers) assert.equal((await card({ error })).result, words)
})

// --- with the signed-in account and a server ------------------------------------------

const LEA = { id: "a1", email: "luna@example.ph", fullName: "Lea Uy", role: "municipal_admin", municipality: "Luna", canViewWellness: false }
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: () => JSON.stringify(LEA), setItem() {}, removeItem() {} },
})

/** The card on the page of an admin of Luna. `answer` is what the server says to a press. */
async function openCard(t: TestContext, answer: (init: RequestInit) => Response | Promise<Response>) {
  await import("react-dom/client")
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"] })
  const server = { answer, sends: 0 }
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = String(input)
    if (path.endsWith("/auth/refresh")) return Response.json({ accessToken: "t", expiresIn: 900 })
    if (path.endsWith("/auth/profile")) return Response.json({ user: LEA })
    assert.equal(`${init.method} ${path}`, "POST /api/admin/sos/test-email")
    server.sends++
    return server.answer(init)
  }) as typeof fetch
  const happens = (work: () => void) =>
    act(async () => {
      work()
      for (let turn = 0; turn < 4; turn++) {
        await new Promise(setImmediate)
        t.mock.timers.tick(0)
      }
    })
  const { SosEmailTest } = await import("./sos-email-test")
  const { AuthProvider } = await import("@/lib/auth-context")
  const client = new QueryClient()
  const view = await run(SosEmailTest, (node) =>
    createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, node)),
  )
  t.after(view.end)
  await happens(() => {})
  const shown = () => card((view.tree() as ReactElement<CardProps>).props)
  return {
    server,
    shown,
    async press(times = 1) {
      const { press } = await shown()
      await happens(() => {
        for (let i = 0; i < times; i++) press()
      })
    },
    seconds: (count: number) => happens(() => t.mock.timers.tick(count * 1000)),
  }
}
const NEVER = (init: RequestInit) =>
  new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))
const NO_ANSWER = "The server did not answer. Check your connection and try again."

test("the address is the one of the signed-in account; two quick presses send one e-mail", async (t) => {
  let arrive = (_: Response) => {}
  const page = await openCard(t, () => new Promise((resolve) => (arrive = resolve)))
  assert.match((await page.shown()).text, /This one is yours: luna@example\.ph\./)
  await page.press(2)
  assert.equal(page.server.sends, 1)
  assert.equal((await page.shown()).button, "Sending…")
  arrive(Response.json({ error: "The server can't send e-mails yet.", code: "SOS_EMAIL_NOT_SET_UP" }, { status: 503 }))
  await page.seconds(0)
  assert.equal((await page.shown()).result, "The server can't send e-mails yet.")

  await page.press()
  assert.equal((await page.shown()).result, "", "the old answer does not stand beside a new try")
  arrive(Response.json({ to: LEA.email }))
  await page.seconds(0)
  assert.equal((await page.shown()).result, "Sent. Look in your inbox and in Spam.")
})

test("a server that says nothing: after some time the card says so, and the button works again", async (t) => {
  const page = await openCard(t, NEVER)
  await page.press()
  await page.seconds(35)
  assert.equal((await page.shown()).button, "Sending…", "our server itself can wait 30 seconds for its mail server")
  await page.seconds(10)
  const late = await page.shown()
  assert.deepEqual([late.button, late.result], ["Send me a test", NO_ANSWER])
  await page.press()
  assert.equal(page.server.sends, 2)
})

test("without internet the card says so at once, and nothing is sent later", async (t) => {
  t.after(() => onlineManager.setOnline(true))
  const page = await openCard(t, () => Promise.reject(new TypeError("Failed to fetch")))
  await page.seconds(0)
  onlineManager.setOnline(false)
  await page.press()
  assert.equal((await page.shown()).result, NO_ANSWER)
  const { sends } = page.server
  onlineManager.setOnline(true)
  await page.seconds(1)
  assert.equal(page.server.sends, sends)
})
