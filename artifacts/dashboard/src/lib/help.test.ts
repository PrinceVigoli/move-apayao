import assert from "node:assert/strict"
import test from "node:test"
import { navPathsFor, type NavOptions } from "./admin-access"
import { helpGroups } from "./help"
import { menuFor } from "./nav"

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

test("a town reads that these pages show only its own drivers, and the province never does", () => {
  const sentences = (role: string) => Object.fromEntries(pagesOf(role).map(({ href, sentence }) => [href, sentence]))
  const town = sentences("municipal_admin")
  for (const page of ["/", "/sos", "/fleet", "/incidents", "/drivers", "/reports"])
    assert.match(town[page]!, /your town/, page)
  // A town gets no accidents and floods, and none of the other accounts.
  assert.doesNotMatch(Object.values(town).join(" "), /[Aa]ccident|everybody else|every driver/)
  assert.doesNotMatch(Object.values(sentences("superadmin")).join(" "), /your town/)
})
