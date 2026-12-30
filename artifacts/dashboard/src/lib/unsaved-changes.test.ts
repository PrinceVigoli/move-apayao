import assert from "node:assert/strict"
import test from "node:test"
import { isInAppPageChange } from "./unsaved-changes"

const HERE = "https://admin.example.test/loops"
const click = (href: string, extra: Partial<Parameters<typeof isInAppPageChange>[0]> = {}) =>
  isInAppPageChange({ href, button: 0, modifier: false, ...extra }, HERE)

test("a plain click on another dashboard page asks first", () => {
  assert.equal(click("/drivers"), true)
  assert.equal(click("https://admin.example.test/"), true)
})

test("same page, new tab, other sites and downloads do not", () => {
  assert.equal(click("/loops"), false)
  // "/office-phone?show=emergency" from the first page's list: the page stays open with what is typed.
  assert.equal(click("/loops?tab=2"), false)
  assert.equal(click("/loops#stops"), false)
  assert.equal(click("/drivers", { target: "_blank" }), false)
  assert.equal(click("/drivers", { modifier: true }), false)
  assert.equal(click("/drivers", { button: 1 }), false)
  assert.equal(click("/export.csv", { download: true }), false)
  assert.equal(click("https://maps.google.com/"), false)
})
