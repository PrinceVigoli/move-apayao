import "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"

test("an e-trike is one filled bolt, in the size and colour of the other signs", async () => {
  const { VehicleIcon } = await import("./vehicle-icon")
  const html = (kind: "ejeep" | "etrike" | "ctrike", labelled?: boolean) =>
    renderToStaticMarkup(createElement(VehicleIcon, { kind, labelled, className: "h-3 w-3 text-muted-foreground" }))
  for (const [kind, sign, filled] of [["ejeep", "bus", false], ["etrike", "zap", true], ["ctrike", "motorbike", false]] as const) {
    const icon = html(kind)
    assert.match(icon, new RegExp(`^<svg [^>]*class="lucide lucide-${sign} h-3 w-3 text-muted-foreground${filled ? " fill-current" : ""}"`), kind)
    assert.equal(icon.match(/<svg/g)?.length, 1, `${kind}: one sign, no badge`)
    assert.match(icon, /^<svg [^>]*aria-hidden="true"/)
  }
  assert.match(html("etrike", true), /^<svg [^>]*role="img" aria-label="E-trike"/)
})
