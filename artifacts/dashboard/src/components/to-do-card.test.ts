import "../test-support/render"
import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  getGetAdminWaitsQueryKey,
  getListActiveSosQueryKey,
  type AdminSos,
  type Municipality,
  type WaitsResponse,
} from "@workspace/api-client-react"
import { Router } from "wouter"
import { anSos, takenSos } from "../test-support/sos"

// Monday, 28 December 2026, 6:12 PM in Manila, as in the drawing the owner said yes to.
const NOW = Date.parse("2026-12-28T10:12:00Z")
// The clock of the page starts when it is loaded.
mock.timers.enable({ apis: ["Date"], now: NOW })
const { ToDoCard, TodayLine } = await import("./to-do-card")

const TOWNS: Municipality[] = ["Calanasan", "Conner", "Flora", "Kabugao", "Luna", "Pudtol", "Santa Marcela"]
const nobody = { count: 0, oldestAt: null }
/** Everything was checked and nothing waits. */
const EMPTY: Omit<WaitsResponse, "checkedAt"> = {
  municipality: null,
  reports: { ...nobody, fromPassengers: 0, fromDrivers: 0 },
  rides: { ...nobody, oldest: null },
  applications: nobody,
  deletions: nobody,
  feedback: { ...nobody, fromPassengers: 0, fromDrivers: 0 },
  trackers: nobody,
  officePhone: { townsWithout: [] },
  emergencyPhones: { missing: [] },
}
const DRAWN: Partial<WaitsResponse> = {
  reports: { count: 2, oldestAt: "2026-12-28T01:07:00Z", fromPassengers: 2, fromDrivers: 0 },
  rides: { count: 1, oldestAt: "2026-12-28T02:45:00Z", oldest: { kind: "trip", id: 409, status: "in_progress" } },
  applications: { count: 3, oldestAt: "2026-12-22T02:00:00Z" },
  deletions: { count: 2, oldestAt: "2026-12-22T02:00:00Z" },
  feedback: { count: 2, oldestAt: "2026-12-27T02:00:00Z", fromPassengers: 2, fromDrivers: 0 },
  officePhone: { townsWithout: TOWNS },
}
/** From two minutes ago. */
const WILMA = anSos({ createdAt: "2026-12-28T10:10:00Z" })

interface Known {
  /** What the server said. `null`: nothing yet. */
  waits?: Partial<WaitsResponse> | null
  sos?: AdminSos[] | null
  /** So many seconds ago. */
  waitsAge?: number
  sosAge?: number
  /** The newest try gave no answer. */
  waitsLost?: boolean
  sosLost?: boolean
  /** The server's clock against the one of this computer, in seconds. */
  serverAhead?: number
  /** The server's clock in the list of SOS, when it does not go with the rest. */
  sosSaid?: string
}

function markup(
  Component: () => React.ReactNode,
  { waits = {}, sos = [], waitsAge = 0, sosAge = 0, waitsLost, sosLost, serverAhead = 0, sosSaid }: Known,
) {
  const client = new QueryClient()
  const put = (queryKey: readonly unknown[], answer: unknown, age: number, lost = false) => {
    if (answer) client.setQueryData(queryKey, answer, { updatedAt: NOW - age * 1000 })
    if (!lost) return
    const query = client.getQueryCache().build(client, { queryKey })
    query.setState({ status: "error", error: new Error("Failed to fetch"), errorUpdateCount: 1 })
  }
  const serverSaid = (age: number) => new Date(NOW + (serverAhead - age) * 1000).toISOString()
  put(getGetAdminWaitsQueryKey(), waits && { ...EMPTY, checkedAt: serverSaid(waitsAge), ...waits }, waitsAge, waitsLost)
  put(getListActiveSosQueryKey(), sos && { items: sos, serverTime: sosSaid ?? serverSaid(sosAge) }, sosAge, sosLost)
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(Router, { ssrPath: "/" }, createElement(Component))),
  )
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
}

const COLOURS = { "bg-destructive/10": "red", "bg-warning/10": "yellow", "bg-muted": "grey", "bg-success/10": "green" }

/** "red siren | SOS from Wilma Accad, CT-122 | 2 minutes ago. Nobody has taken it yet. | Open /sos/7" */
function readLine(line: string): string {
  const [soft] = /bg-destructive\/10|bg-warning\/10|bg-muted|bg-success\/10/.exec(line)!
  const button = /<(?:a|button)\b([^>]*)>(.*?)<\/(?:a|button)>/.exec(line)!
  const address = /href="([^"]*)"/.exec(button[1]!)?.[1]
  return [
    `${COLOURS[soft as keyof typeof COLOURS]} ${/lucide-([a-z-]+)/.exec(line)![1]}`,
    ...[...line.matchAll(/<p\b[^>]*>(.*?)<\/p>/g)].map(([, words]) => words),
    [button[2]!.replace(/<[^>]*>/g, ""), address].filter(Boolean).join(" "),
  ].join(" | ")
}

function card(known: Known = {}) {
  const html = markup(ToDoCard, known)
  return {
    html,
    text: html.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|"),
    lines: [...html.matchAll(/<li\b.*?<\/li>/g)].map(([line]) => readLine(line)),
    greyRows: html.split("animate-pulse").length - 1,
  }
}
const NOTHING = /Nothing waits/

test("the card of the drawing: the signs in their colours, the words, the buttons, the last line", () => {
  const { lines, text } = card({ waits: DRAWN, sos: [WILMA] })
  assert.deepEqual(lines, [
    "red siren | SOS from Wilma Accad, CT-122 | 2 minutes ago. Nobody has taken it yet. | Open /sos/7",
    "red phone | Drivers can't call the office | The number of the provincial office is empty. | Add it /office-phone",
    "red triangle-alert | 2 reports from passengers are open | The oldest is from today, 9:07 AM. | Read /incidents?status=open",
    "yellow clock | 1 ride has not ended | Trip #409, in progress since 10:45 AM. | Look /trips?show=not-ended",
    "yellow user-check | 3 new drivers wait for your yes | The oldest has waited since 22 December. | Check /drivers?tab=applications",
    "grey user-x | 2 people want their account deleted | The first one must be done by 21 January. | Look /account-deletion",
    "grey message-square | 2 new messages about the app | From passengers, since 27 December. | Read /feedback?status=open",
  ])
  assert.match(text, /^\|To do today\|Updated a moment ago\|/)
  assert.match(text, /\|Nothing waits for you: trackers\.\|$/)
})

test("the lines that are not in the drawing have their own signs too", () => {
  const waits: Partial<WaitsResponse> = {
    trackers: { count: 1, oldestAt: "2026-12-28T01:07:00Z" },
    emergencyPhones: { missing: [{ kind: "police", towns: TOWNS }] },
    ejeep: {
      problems: [
        {
          kind: "not_left", runId: 12, serviceDate: "2026-12-28", direction: "to_asc", departureAt: "2026-12-28T11:30:00+08:00",
          startedAt: null, people: 6, more: 0, atFirstStop: true,
        },
      ],
    },
  }
  const { lines } = card({ waits, sos: [takenSos()] })
  assert.deepEqual(
    lines.map((line) => line.split(" | ").slice(0, 2)),
    [
      ["yellow siren", "SOS from Wilma Accad, CT-122, is not closed"],
      ["yellow waypoints", "The 11:30 AM e-jeep to Luna has not left"],
      ["yellow phone-missed", "Emergency numbers are missing"],
      ["yellow radio", "1 tracker alert waits"],
    ],
  )
})

test("a screen reader hears what each button is for, and the keyboard stops once in each line", () => {
  const { html } = card({ waits: { ...DRAWN, trackers: null }, sos: [WILMA] })
  const stops = [...html.matchAll(/<(?:a|button)\b[^>]*>/g)].map(([tag]) => /aria-label="([^"]*)"/.exec(tag)?.[1])
  assert.deepEqual(stops, [
    "Open: SOS from Wilma Accad, CT-122",
    "Add it: Drivers can't call the office",
    "Read: 2 reports from passengers are open",
    "Try again: trackers",
    "Look: 1 ride has not ended",
    "Check: 3 new drivers wait for your yes",
    "Look: 2 people want their account deleted",
    "Read: 2 new messages about the app",
  ])
})

test("the whole line can be pressed, not only the button; on a phone the button is 44 px high", () => {
  const { html } = card({ waits: { rides: null }, sos: [WILMA] })
  const [sos, rides] = [...html.matchAll(/<li\b[^>]*class="([^"]*)".*?<(?:a|button)\b[^>]*class="([^"]*)"/g)].map(
    ([, line, button]) => ({ line: line!.split(" "), button: button!.split(" ") }),
  )
  assert.ok(sos!.line.includes("relative"))
  for (const name of ["after:absolute", "after:inset-0"]) assert.ok(sos!.button.includes(name), name)
  // index.css makes a button `relative` for its own hover layer. Then the link would end at the edge of the button.
  for (const name of ["no-default-hover-elevate", "no-default-active-elevate"])
    assert.ok(sos!.button.includes(name), name)
  assert.ok(!rides!.button.includes("after:inset-0"), "there is no page behind a line that was not checked")
  for (const { button } of [sos!, rides!]) assert.ok(button.includes("h-11"))
})

test("a line without a small sentence has no empty paragraph", () => {
  const { html, lines } = card({
    waits: { reports: { count: 1, oldestAt: null, fromPassengers: 1, fromDrivers: 0 }, rides: null },
  })
  assert.deepEqual(lines, [
    "red triangle-alert | 1 report from a passenger is open | Read /incidents?status=open",
    "yellow circle-question-mark | Could not check: rides. | Try again",
  ])
  assert.doesNotMatch(html, /<p\b[^>]*><\/p>/)
})

test("nothing waits: the card says so with a tick, and says what was checked", () => {
  const province = card()
  assert.equal(
    province.text,
    "|To do today|Updated a moment ago|Nothing waits for you|Checked: SOS, office phone, reports, rides, new drivers, trackers, account deletion and messages.|",
  )
  assert.match(province.html, /lucide-check\b/)

  // An admin of a town has only these, and must not read that the rest is fine.
  const { applications, officePhone, emergencyPhones } = EMPTY
  const town = { municipality: "Luna", applications, officePhone, emergencyPhones } as Partial<WaitsResponse>
  const others = {
    reports: undefined,
    rides: undefined,
    deletions: undefined,
    feedback: undefined,
    trackers: undefined,
  }
  assert.match(
    card({ waits: { ...others, ...town } }).text,
    /\|Nothing waits for you\|Checked: SOS, office phone and new drivers\.\|$/,
  )
})

test("an SOS that somebody took is not 'Nothing waits for you'", () => {
  const { text, lines } = card({ sos: [takenSos()] })
  assert.deepEqual(lines, [
    "yellow siren | SOS from Wilma Accad, CT-122, is not closed | Rosa Tamayo took it at 6:07 PM. | Open /sos/7",
  ])
  assert.match(text, /\|Nothing waits for you: office phone, reports, .* and messages\.\|$/)
})

test("a part that the server could not check says so, and is not among what is empty", () => {
  const { lines, text } = card({ waits: { rides: null, applications: null } })
  assert.deepEqual(lines, ["yellow circle-question-mark | Could not check: rides and new drivers. | Try again"])
  assert.match(
    text,
    /\|Nothing waits for you: SOS, office phone, reports, trackers, account deletion and messages\.\|$/,
  )
})

test("while the first answers are on their way there are three grey rows, no 0 and no 'Nothing waits'", () => {
  const { text, greyRows } = card({ waits: null, sos: null })
  assert.deepEqual([text, greyRows], ["|To do today|Checking what waits…|", 3])
})

test("an SOS stands there at once, whatever else is still loading", () => {
  const { lines, text, greyRows } = card({ waits: null, sos: [WILMA] })
  assert.equal(lines.length, 1)
  assert.match(text, /\|SOS from Wilma Accad, CT-122\|.*\|Checking what waits…\|$/)
  assert.equal(greyRows, 3)
  assert.doesNotMatch(card({ waits: null }).text, NOTHING, "that no SOS waits is not all that the person wants to know")
})

test("only the list of SOS is still loading: one grey row on top, and nothing is called empty yet", () => {
  const { text, greyRows, lines } = card({ waits: DRAWN, sos: null })
  assert.match(text, /^\|To do today\|Updated a moment ago\|Checking for SOS…\|Drivers can't call the office\|/)
  assert.deepEqual([greyRows, lines.length], [1, 6])
  assert.doesNotMatch(text, NOTHING)
  assert.doesNotMatch(card({ sos: null }).text, NOTHING)
})

test("what waits could not be read: the SOS stay, and the card says that the rest is not known", () => {
  const says = (title: string) => `|${title}|The page could not check it. It tries again by itself.|Try again|`
  const withSos = card({ waits: null, waitsLost: true, sos: [WILMA] })
  assert.equal(withSos.lines.length, 1)
  assert.ok(withSos.text.endsWith(says("It is not known what else waits")), withSos.text)

  const without = card({ waits: null, waitsLost: true })
  assert.equal(
    without.text,
    `|To do today${says("It is not known what waits")}Nothing waits for you: SOS.|`,
    "no 0, no 'Updated a moment ago', and only what was really checked is called empty",
  )

  const both = card({ waits: null, waitsLost: true, sos: null, sosLost: true })
  assert.deepEqual(both.lines, ["red circle-question-mark | Could not check for SOS. | Try again"])
  assert.ok(both.text.endsWith(says("It is not known what waits")), both.text)
})

test("the newest try failed: the old lines stay under a box that says from when they are, and none of it is called empty", () => {
  const { lines, text } = card({ waits: DRAWN, waitsAge: 60, waitsLost: true, sos: [] })
  assert.equal(lines.length, 6)
  assert.match(
    text,
    /^\|To do today\|The list is not up to date\|What you see is from 6:11 PM\. The page keeps trying\.\|Try again\|Drivers can't call the office\|/,
  )
  assert.match(text, /\|Nothing waits for you: SOS\.\|$/)

  // Nothing waited at 6:11 PM. That is all the card can say, and it says no more.
  assert.equal(
    card({ waitsAge: 60, waitsLost: true }).text,
    "|To do today|The list is not up to date|What you see is from 6:11 PM. The page keeps trying.|Try again|Nothing waits for you: SOS.|",
  )
})

test("an old list of SOS: the SOS stays with what was true then; without one nobody says 'no SOS'", () => {
  for (const old of [{ sosAge: 31 }, { sosAge: 20, sosLost: true }]) {
    const [line] = card({ ...old, sos: [WILMA] }).lines
    assert.equal(
      line,
      "red siren | SOS from Wilma Accad, CT-122 | 2 minutes ago. At 6:11 PM nobody had taken it. | Open /sos/7",
    )
    const without = card({ ...old })
    assert.deepEqual(without.lines, ["red circle-question-mark | Could not check for SOS. | Try again"])
    assert.match(without.text, /\|Nothing waits for you: office phone, /)
    assert.match(without.html, /aria-label="Try again: SOS"/)
  }
})

test("an answer from an hour ago, though no try has failed: no red box, but the card says how old it is", () => {
  const { lines, text } = card({ waits: DRAWN, waitsAge: 3600 })
  assert.equal(lines.length, 6)
  assert.match(text, /^\|To do today\|Updated 1 hour ago\|Drivers can't call the office\|/)
  assert.match(text, /\|Nothing waits for you: SOS\.\|$/)
  assert.doesNotMatch(text, /not up to date/)

  // Nothing waited then. That is no news now, and an empty card would look like "nothing".
  const quiet = card({ waitsAge: 3600 })
  assert.deepEqual([quiet.text, quiet.greyRows], ["|To do today|Updated 1 hour ago|Checking what waits…|", 3])
})

test("'Updated' counts from the older of the two readings", () => {
  assert.match(card({ waitsAge: 5, sosAge: 130 }).text, /\|Updated 2 minutes ago\|/)
  assert.match(card({ waitsAge: 130, sosAge: 5 }).text, /\|Updated 2 minutes ago\|/)
})

test("the clock of the office computer is wrong: every time and every age is the server's", () => {
  // This computer says 6:12 PM, the server 6:03 PM.
  const slow = { serverAhead: -540 }
  const sos = [anSos({ createdAt: "2026-12-28T10:01:00Z" })]
  assert.match(card({ ...slow, sos }).lines[0]!, /\| 2 minutes ago\. Nobody has taken it yet\. \|/)
  const lost = card({ ...slow, sos, sosAge: 60, sosLost: true, waits: DRAWN, waitsAge: 120, waitsLost: true })
  assert.match(lost.lines[0]!, /\| 2 minutes ago\. At 6:02 PM nobody had taken it\. \|/)
  assert.match(lost.text, /\|What you see is from 6:01 PM\. /)

  // Here it is still Monday, for the server it is Tuesday.
  const tuesday = { serverAhead: 6 * 3600 }
  assert.match(card({ ...tuesday, waits: DRAWN }).text, /\|The oldest is from yesterday, 9:07 AM\.\|/)
  assert.equal(markup(TodayLine, tuesday), "<span>Tuesday, 29 December 2026</span>")
  assert.equal(markup(TodayLine, { ...tuesday, waits: null }), "<span>Tuesday, 29 December 2026</span>")
  assert.equal(markup(TodayLine, { ...tuesday, sos: null }), "<span>Tuesday, 29 December 2026</span>")
  assert.equal(
    markup(TodayLine, { waits: null, sos: null }),
    "<span>Monday, 28 December 2026</span>",
    "until the first answer",
  )
})

test("somebody has put the clock of the computer right: the newest answer says what time it is", () => {
  // Two minutes ago this computer said 6:10 PM, when it was 6:01 PM on the server.
  const before = "2026-12-28T10:01:00Z"
  const newSos = card({ waits: { ...DRAWN, checkedAt: before }, waitsAge: 120, sos: [WILMA] })
  assert.match(newSos.lines[0]!, /\| 2 minutes ago\. /)
  const client = { waits: DRAWN, sos: [WILMA], sosAge: 20, sosSaid: before }
  assert.match(card(client).lines[0]!, /\| 2 minutes ago\. /)
})
