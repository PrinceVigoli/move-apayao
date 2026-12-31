import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import test from "node:test"
import { navPathsFor, type NavOptions } from "./admin-access"
import { ejeepAnswers, helpGroups } from "./help"
import { menuFor, menuWordFor } from "./nav"

const ACCOUNTS: [role: string, options?: NavOptions][] = [
  ["admin"],
  ["admin", { canViewWellness: true, wellnessOn: true }],
  ["superadmin"],
  ["municipal_admin"],
  ["developer"],
]
const pagesOf = (role: string, options?: NavOptions) =>
  helpGroups(role, navPathsFor(role, options)).flatMap(({ pages }) => pages)

test("every page that an account may open is explained once, in a whole sentence", () => {
  for (const [role, options] of ACCOUNTS) {
    const pages = pagesOf(role, options)
    // "/users" is one of the lists on People, and nobody asks Help what Help is.
    const open = navPathsFor(role, options).filter((path) => path !== "/users" && path !== "/help")
    assert.deepEqual(pages.map(({ href }) => href).sort(), open.sort(), role)
    for (const { word, sentence } of pages) assert.match(sentence ?? "", /^[A-Z].{15,}\.$/, `${role}: ${word}`)
    assert.equal(new Set(pages.map(({ sentence }) => sentence)).size, pages.length, `${role}: two pages, one sentence`)
  }
})

test("the list looks like the menu: its headings, its order, and at the end what stands behind More", () => {
  for (const [role, options] of ACCOUNTS) {
    const paths = navPathsFor(role, options)
    const { groups, more } = menuFor(role, paths)
    const menu = groups.map(({ label, items }) => [label, ...items.map((item) => item.label)])
    if (more.length > 0) menu.push(["More", ...more.map((item) => item.label)])
    const list = helpGroups(role, paths).map(({ heading, pages }) => [heading, ...pages.map(({ word }) => word)])
    assert.deepEqual(list, menu, role)
  }
  assert.equal(helpGroups("superadmin", navPathsFor("superadmin")).at(-1)?.heading, "More")
})

test("who looks for a word from before finds the page that has another one now", () => {
  const renamed = (role: string) =>
    Object.fromEntries(pagesOf(role).flatMap(({ word, before }) => (before ? [[before, word]] : [])))
  assert.deepEqual(renamed("superadmin"), {
    "SOS alerts": "SOS",
    "Fleet map": "Map",
    Trips: "Rides",
    Incidents: "Reports from people",
    "Drivers and Users": "People",
    "C-trike fare policy": "C-trike fare",
    "Phone numbers": "Office phone",
    Analytics: "Statistics",
    Reports: "Files for DOST",
  })
  // For a town "Drivers" is still "Drivers", and it never had "Users".
  assert.deepEqual(renamed("municipal_admin"), {
    "SOS alerts": "SOS",
    "Fleet map": "Map",
    Incidents: "SOS history",
    "Phone numbers": "Office phone",
    Reports: "Files to download",
  })
})

/** The source of a file, seen from here. Without its comments: nobody reads those on a page. */
const source = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*/g, "")
/** The page E-jeep, without the page of its stops. */
const ejeepPage = () =>
  ["../pages/", "../components/", "./"].flatMap((folder) =>
    readdirSync(new URL(folder, import.meta.url))
      .filter((file) => /^(loops|ejeep)\b(?!-(stops|road-line))(?!.*\.test\.)/.test(file))
      .map((file) => source(folder + file)),
  ).join("\n")

test("what to do with the e-jeep is told to everybody who has its page, and to nobody else", () => {
  for (const [role, options] of ACCOUNTS) {
    const paths = navPathsFor(role, options)
    const answers = ejeepAnswers(paths)
    assert.equal(answers.length > 0, paths.includes("/loops"), role)
    for (const { when, answer } of answers) {
      assert.match(when, /^[A-Z].{10,}[^.]$/)
      assert.match(answer, /^[A-Z].{15,}\.$/, when)
    }
    const page = pagesOf(role, options).find(({ href }) => href === "/loops")
    if (page) assert.match(page.sentence!, /stops.*Cancel/, "what the office does there, not only what it sees")
  }
})

test("the e-jeep answers: what the office must know before it presses", () => {
  const answers = ejeepAnswers(["/loops"])
  const about = (what: RegExp) => answers.find(({ when }) => what.test(when))!.answer
  // Of the people without a booking the system knows nobody.
  assert.match(about(/holiday/), /Everybody who booked gets a message\. .*not booked get no message.*in another way too\.$/)
  assert.match(about(/ill/), /own account/)
  assert.match(about(/after all/), /same places.*Later they must book again/)

  // The numbers are those of the server. Today can be booked too: the last day is one less away.
  const server = (file: string, line: RegExp) => Number(line.exec(source(`../../../api-server/src/lib/${file}`))?.[1])
  assert.deepEqual([server("fixed-loop-schedule.ts", /BOOKING_DAYS = (\d+)/) - 1, /from (\w+) days before/.exec(about(/holiday/))?.[1]], [6, "six"])
  const samePlaces = server("ejeep-cancel.ts", /SAME_PLACES_MS = (\d+) \* 60_000/)
  assert.equal(Number(/Within (\d+) minutes/.exec(about(/after all/))?.[1]), samePlaces)
  assert.equal(Number(/more than (\d+) minutes, people must book again\.$/.exec(about(/longer time/))?.[1]), samePlaces)
  // "Who still waits ..." begins like a question.
  for (const { answer } of answers) assert.doesNotMatch(answer, /(^|\. )Who /)
})

test("every word in quotation marks stands on the page E-jeep, in the menu or in an app, exactly like this", () => {
  const page = ejeepPage()
  const elsewhere: Record<string, string> = {
    People: `"${menuWordFor("/drivers", "admin")}"`,
    Cancelled: source("../../../mobile/lib/ejeep-booking.ts"),
    "Start duty": source("../../../driver/lib/shift-words.ts"),
  }
  const words = ejeepAnswers(["/loops"]).flatMap(({ answer }) => [...answer.matchAll(/"([^"]+)"/g)].map(([, word]) => word!))
  assert.ok(words.length > 8, `only ${words.length} words`)
  // A text of its own, not a part of a longer one.
  const stands = (word: string) => new RegExp(`(^|[>"'\`])\\s*${word}\\s*($|[<{"'\`])`, "m").test(elsewhere[word] ?? page)
  assert.deepEqual(words.filter((word) => !stands(word)), [])
})

test("a town reads that these pages show only its own drivers, and the province never does", () => {
  const sentences = (role: string) => Object.fromEntries(pagesOf(role).map(({ href, sentence }) => [href, sentence]))
  const town = sentences("municipal_admin")
  for (const page of ["/", "/sos", "/fleet", "/incidents", "/drivers", "/reports"])
    assert.match(town[page]!, /your town/, page)
  // A town gets no accidents and floods, and none of the other accounts.
  assert.doesNotMatch(Object.values(town).join(" "), /[Aa]ccident|everybody else|every driver/)
  assert.doesNotMatch(Object.values(sentences("superadmin")).join(" "), /your town/)
})
