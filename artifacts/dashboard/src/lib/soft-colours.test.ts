import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import test from "node:test"

const src = new URL("../", import.meta.url)
const css = readFileSync(new URL("index.css", src), "utf8")
const OLD_BROWSERS = "@supports not (color: color-mix(in lab, red, red)) {"

/** Every soft fill of a colour that is also used for text, as the pages write it. */
function softFills(): string[] {
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file) && !/\.test\./.test(file))
  const found = files.flatMap((file) => [
    ...readFileSync(new URL(file.replaceAll("\\", "/"), src), "utf8").matchAll(
      /(?<=["'`\s])((?:hover:|has-\[:checked\]:)?bg-(?:success|warning|info|destructive|primary|accent)\/[\d.]+)(?=["'`\s])/g,
    ),
  ])
  return [...new Set(found.map((match) => match[1]!))]
}

test("a browser without color-mix() gets every soft colour too, else its words stand on the full colour and can't be read", () => {
  const at = css.indexOf(OLD_BROWSERS)
  assert.ok(at > 0)
  const block = css.slice(at)
  const fills = softFills()
  assert.ok(fills.includes("bg-destructive/5") && fills.includes("bg-success/7") && fills.includes("has-[:checked]:bg-primary/5") && fills.length > 8, fills.join())
  for (const name of fills) {
    const [, when, colour, percent] = /^(hover:|has-\[:checked\]:)?bg-([\w-]+)\/([\d.]+)$/.exec(name)!
    const rule = `[class~="${name}"]${when === "hover:" ? ":hover" : when ? ":has(:checked)" : ""} { background-color: hsl(var(--${colour}) / ${percent}%); }`
    assert.ok(block.includes(rule), `index.css, at the end: ${rule}`)
  }
})
