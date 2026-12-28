import assert from "node:assert/strict"
import test from "node:test"
import { MapPin, Signpost } from "lucide-react"
import { NAV_GROUPS } from "../lib/nav"
import { NAV_ICONS } from "./nav-icons"

test("every nav row has its own icon; E-trike routes is a signpost, Places a pin", () => {
  const hrefs = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.href))
  for (const href of hrefs) assert.ok(NAV_ICONS[href], href)
  assert.equal(new Set(hrefs.map((h) => NAV_ICONS[h])).size, hrefs.length)
  assert.equal(NAV_ICONS["/etrike-routes"], Signpost)
  assert.equal(NAV_ICONS["/places"], MapPin)
})
