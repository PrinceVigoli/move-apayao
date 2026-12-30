import "../test-support/render"
import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { BrandMark } from "./brand-mark"

test("the sign stands before the name, and a screen reader hears the name once", () => {
  for (const props of [{ onDark: true }, { onDark: true, showName: false }, { subtitle: "Admin dashboard" }]) {
    const html = renderToStaticMarkup(createElement(BrandMark, props))
    assert.match(html, /^<span[^>]*><svg [^>]*aria-hidden="true"/, JSON.stringify(props))
    const words = html.replace(/<svg.*?<\/svg>/s, "").replace(/<[^>]*>/g, "")
    assert.equal(words, `MOVE Apayao${props.subtitle ?? ""}`, JSON.stringify(props))
  }
})
