import assert from "node:assert/strict"
import test from "node:test"
import { AlertTriangle, CircleHelp, Ellipsis, LocateFixed, MapPin, Phone, Signpost, Users } from "lucide-react"
import { GIS_PATH, PROVINCIAL_PATHS, WELLNESS_PATH } from "../lib/admin-access"
import { menuFor } from "../lib/nav"
import { MORE_ICON, NAV_ICONS, navIcon } from "./nav-icons"

const PAGES = [...PROVINCIAL_PATHS, WELLNESS_PATH, GIS_PATH, "/help"]

test("every page has a sign, and no two signs in the menu are the same", () => {
  for (const page of PAGES) assert.ok(NAV_ICONS[page], page)
  const { groups, more, help } = menuFor("superadmin", PAGES)
  const entries = [...groups.flatMap(({ items }) => items), ...more, help!]
  const signs = [...entries.map(({ href }) => navIcon(href)), MORE_ICON]
  assert.equal(new Set(signs).size, signs.length)
})

test("the signs of the drawing", () => {
  assert.equal(navIcon("/drivers"), Users, "People: two persons")
  assert.equal(navIcon("/incidents"), AlertTriangle, "Reports from people: a triangle")
  assert.equal(navIcon("/etrike-routes"), Signpost)
  assert.equal(navIcon("/places"), MapPin)
  assert.equal(navIcon("/fleet"), LocateFixed, "Map: not the pin of Places")
  assert.equal(navIcon("/office-phone"), Phone)
  assert.equal(navIcon("/help"), CircleHelp)
  assert.equal(MORE_ICON, Ellipsis)
})

test("a page that somebody forgot does not look like Overview", () => {
  assert.ok(navIcon("/new-page"))
  assert.notEqual(navIcon("/new-page"), navIcon("/"))
})
