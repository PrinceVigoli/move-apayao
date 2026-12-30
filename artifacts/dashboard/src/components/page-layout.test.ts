import "../test-support/render"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"

test("a heading block has no fixed height on a phone, where it stands above its content", async () => {
  const { PageHeader } = await import("./page-header")
  const { SectionCard } = await import("./section-card")
  const html = renderToStaticMarkup(createElement(PageHeader, { title: "A" })) + renderToStaticMarkup(createElement(SectionCard, { title: "B" }))
  // In a column, a flex basis is a height: 20rem left a big empty gap under every page title.
  assert.equal(html.match(/sm:flex-\[1_1_\d+rem\]/g)?.length, 2)
  assert.doesNotMatch(html, /[" ]flex-\[1_1_/)
})

test("the row of tabs stands right under the title, before the sentence about the page", async () => {
  const { PageHeader } = await import("./page-header")
  const html = (tabs?: string) => renderToStaticMarkup(createElement(PageHeader, { title: "People", description: "Everybody", tabs }))
  assert.match(html("THE ROW"), /People<\/h1><\/div><div[^>]*>THE ROW<\/div><p[^>]*>Everybody</)
  assert.equal(html("THE ROW").replace(/<div[^>]*>THE ROW<\/div>/, ""), html(), "a page without a row has no empty place for it")
})

test("the menu and the page keep their hidden labels inside, so the window has one scroll bar", () => {
  // A screen-reader label is position:absolute. In a scroll area that is not itself positioned it makes the whole window taller.
  const source = readFileSync(new URL("./shell.tsx", import.meta.url), "utf8")
  const areas = [...source.matchAll(/className="([^"]*overflow-y-auto[^"]*)"/g)].map((m) => m[1]!)
  assert.equal(areas.length, 2)
  for (const area of areas) assert.match(area, /(^| )relative( |$)/)
})
