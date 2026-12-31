import "../test-support/render"
import { tab } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { getGetWellnessSettingQueryKey, getListActiveSosQueryKey } from "@workspace/api-client-react"
import { Router } from "wouter"
import { canOpenPath, navPathsFor } from "@/lib/admin-access"
import { ejeepAnswers, helpGroups } from "@/lib/help"
import { menuWordFor } from "@/lib/nav"
import { SOS_SILENT_KEY } from "@/lib/sos"
import { SOS_NOW, anSos } from "../test-support/sos"

const OFFICE = { id: "a1", email: "office@example.ph", role: "admin", municipality: null, canViewWellness: false }
const TOWN = { ...OFFICE, id: "m1", role: "municipal_admin", municipality: "Luna" }

/** Something as this account sees it, on a computer where somebody made the SOS with these numbers silent. */
async function markup(t: TestContext, user: typeof OFFICE | typeof TOWN, node: ReactNode, client = new QueryClient(), silent = "") {
  const localStorage = { getItem: (key: string) => (key === SOS_SILENT_KEY ? silent : JSON.stringify(user)) }
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  t.after(() => original && Object.defineProperty(globalThis, "localStorage", original))
  Object.defineProperty(globalThis, "localStorage", { value: localStorage, configurable: true })
  Object.assign(tab, { localStorage })
  const { AuthProvider } = await import("../lib/auth-context")
  const page = createElement(AuthProvider, null, createElement(Router, { ssrPath: "/help" }, node))
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, page))
  client.clear()
  return html.replaceAll("&quot;", '"').replaceAll("&#x27;", "'")
}

const plain = (html: string) => html.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|")

async function help(t: TestContext, user: typeof OFFICE | typeof TOWN, client?: QueryClient) {
  const { default: Help } = await import("./help")
  const html = await markup(t, user, createElement(Help), client)
  return {
    text: plain(html),
    headings: [...html.matchAll(/<(h\d)\b[^>]*>(.*?)<\/\1>/g)].map(([, level, words]) => `${level} ${words}`),
    steps: [...(/<ol\b.*?<\/ol>/.exec(html)?.[0] ?? "").matchAll(/<li\b.*?<\/li>/g)].map(([step]) => plain(step)),
    lines: [...html.matchAll(/<ul\b.*?<\/ul>/g)].flatMap(([list]) =>
      [...list.matchAll(/<li\b.*?<\/li>/g)].map(([line]) => line),
    ),
  }
}
const addressesIn = (line: string) => [...line.matchAll(/<a\b[^>]*href="([^"]*)"/g)].map(([, href]) => href!)

/** "route | Rides /trips | The rides that passengers order, and why some were cancelled. | Before: Trips" */
const readLine = (line: string) =>
  [
    /lucide-([a-z\d-]+)/.exec(line)![1],
    `${/<a\b[^>]*>(.*?)<\/a>/.exec(line)![1]} ${addressesIn(line)}`,
    ...[...line.matchAll(/<p\b[^>]*>(.*?)<\/p>/g)].map(([, words]) => words),
  ].join(" | ")

test("the page of the drawing: first what to do when an SOS comes, then every page with its sign, its link and its old word", async (t) => {
  const { text, headings, steps, lines } = await help(t, OFFICE)
  assert.match(text, /^\|Help\|What each page is for, and what to do when an SOS comes\.\|When an SOS comes\|1\|/)
  assert.deepEqual(headings, [
    "h1 Help",
    "h2 When an SOS comes",
    "h2 When something happens with the e-jeep",
    "h2 What each page is for",
    "h3 Every day",
    "h3 The service",
    "h3 Numbers",
    "h3 More",
  ])
  assert.match(text, /\|When something happens with the e-jeep\|All of this is on the page \|E-jeep\|\.\|One trip can't run\|Press "Cancel" /)
  for (const { when, answer } of ejeepAnswers(["/loops"])) assert.ok(text.includes(`|${when}|${answer}|`), when)
  assert.deepEqual(
    steps.map((step) => step.slice(0, 7)),
    ["|1|Pres", "|2|Pres", "|3|Call", "|4|No a", "|5|When"],
  )

  assert.deepEqual(
    lines.flatMap(addressesIn),
    helpGroups("admin", navPathsFor("admin")).flatMap(({ pages }) => pages.map(({ href }) => href)),
  )
  const shown = lines.map(readLine)
  for (const line of [
    "layout-dashboard | Overview / | Everything that waits for the office, the most urgent on top.",
    "route | Rides /trips | The rides that passengers order, and why some were cancelled. | Before: Trips",
    "users | People /drivers | The drivers, new drivers who wait for your yes, and everybody else who has an account. | Before: Drivers and Users",
    "scroll-text | Audit logs /audit-logs | Who did what in this admin system, and when.",
  ]) {
    assert.ok(shown.includes(line), `${line}\nis not in\n${shown.join("\n")}`)
  }
})

test("a town: only pages that it may open, in its own words, and the provincial office closes the SOS", async (t) => {
  const { text, headings, steps, lines } = await help(t, TOWN)
  assert.deepEqual(
    headings.slice(3),
    ["h3 Every day", "h3 The service", "h3 Numbers"],
    "nothing stands behind More, so there is no More",
  )
  for (const href of lines.flatMap(addressesIn)) assert.ok(canOpenPath("municipal_admin", href), href)
  assert.ok(
    lines
      .map(readLine)
      .includes(
        "triangle-alert | SOS history /incidents | Past and current SOS from drivers of your town. | Before: Incidents",
      ),
  )
  assert.equal(steps.length, 5)
  assert.equal(
    steps[4],
    "|5|When the driver is safe or help has come, tell the provincial office. Only that office can close the SOS.|",
  )
  assert.doesNotMatch(text, /Close the SOS|how it ended|e-jeep/, "nor a word about a page that a town does not have")
})

test("every button that Help names is where Help says it is, with exactly this word", async (t) => {
  const { SosBanner } = await import("../components/sos-banner")
  const { SosSteps } = await import("../components/sos-steps")
  const { SosActionView } = await import("../components/sos-action-dialog")
  const { SosAlarmTest } = await import("../components/sos-alarm-test")
  const { AlertDialog } = await import("../components/ui/alert-dialog")
  /** What stands on the buttons and links, for the eye. */
  const buttonsOf = async (node: ReactNode, client?: QueryClient, silent?: string) => {
    const seen = (await markup(t, OFFICE, node, client, silent)).replace(
      /<(span|svg)\b[^>]*(?:aria-hidden="true"|class="sr-only")[^>]*>.*?<\/\1>/g,
      "",
    )
    return [...seen.matchAll(/<(a|button)\b[^>]*>(.*?)<\/\1>/g)].map(([, , inside]) => inside!.replace(/<[^>]*>/g, ""))
  }
  const nothing = () => {}
  const redLineWhen = (silent: string) => {
    const waiting = new QueryClient()
    waiting.setQueryData(getListActiveSosQueryKey(), { items: [anSos()], serverTime: new Date().toISOString() })
    return buttonsOf(createElement(SosBanner), waiting, silent)
  }
  const redLine = [...(await redLineWhen("")), ...(await redLineWhen(String(anSos().id)))]
  const sosPage = await buttonsOf(
    createElement(SosSteps, {
      sos: anSos(),
      now: new Date(SOS_NOW),
      sinceRead: 0,
      mayClose: true,
      town: "Luna",
      onTown: nothing,
      help: [],
      mayChangeNumbers: true,
      provincePhone: null,
      onAct: nothing,
    }),
  )
  const question = await buttonsOf(
    createElement(
      AlertDialog,
      { open: true },
      createElement(SosActionView, {
        action: "acknowledge",
        driver: null,
        label: "",
        anotherWaits: false,
        noPhone: false,
        draft: { result: null, note: "" },
        onDraft: nothing,
        sending: false,
        problem: null,
        onSend: nothing,
        onBack: nothing,
      }),
    ),
  )
  const alarmCard = await buttonsOf(createElement(SosAlarmTest))

  const { text } = await help(t, OFFICE)
  const checked = new Set<string>()
  for (const [sentence, place, buttons] of [
    [/Press "([^"]+)" in the red line/, "in the red line", redLine],
    [/or "([^"]+)" in the menu/, "in the menu", [menuWordFor("/sos", "admin")]],
    [/Press "([^"]+)", and once more in the window that opens/, "on the page of the SOS", sosPage],
    [/Press "([^"]+)", and once more in the window that opens/, "in the window", question],
    [/press "([^"]+)" and choose how it ended/, "on the page of the SOS", sosPage],
    [/To hear the alarm, open SOS in the menu and press "([^"]+)"/, "on the SOS page", alarmCard],
    [/Click on the page, or press "([^"]+)"/, "in the red line", redLine],
    [/"([^"]+)" is only for the SOS that is there now: the next one rings again\./, "in the red line", redLine],
  ] as const) {
    const word = sentence.exec(text)?.[1]
    assert.ok(word && buttons.includes(word), `"${word}" is not ${place}: ${buttons.join(", ")}`)
    checked.add(word)
  }
  // The words about the e-jeep: lib/help.test.ts looks for them.
  const named = [...text.replace(/\|When something happens with the e-jeep\|.*(?=\|What each page is for\|)/, "").matchAll(/"([^"]+)"/g)].map(([, word]) => word!)
  assert.deepEqual(
    [...new Set(named)].sort(),
    [...checked].sort(),
    "a word in quotation marks that this test does not look for",
  )
})

test("Driver wellness is explained to those who have it in their menu, and to nobody else", async (t) => {
  const explains = async (canViewWellness: boolean, enabled?: boolean) => {
    const client = new QueryClient()
    if (enabled !== undefined) client.setQueryData(getGetWellnessSettingQueryKey(), { enabled })
    return /Driver wellness/.test((await help(t, { ...OFFICE, canViewWellness }, client)).text)
  }
  assert.equal(await explains(true, true), true)
  assert.deepEqual(
    [await explains(true, false), await explains(true), await explains(false, true)],
    [false, false, false],
  )
})

test("a line has one stop for the keyboard and can be hit everywhere with a thumb", async (t) => {
  const { lines } = await help(t, OFFICE)
  for (const line of lines) {
    const [link, ...more] = line.match(/<(?:a|button)\b[^>]*>/g)!
    assert.deepEqual(more, [], readLine(line))
    assert.match(link!, /class="[^"]*\bafter:absolute after:inset-0\b/, readLine(line))
    assert.match(line, /^<li class="relative /, "the link fills this line, not the whole page")
    assert.match(link!, /focus-visible:/, "a keyboard shows where it is")
  }
})
