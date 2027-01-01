import assert from "node:assert/strict"
import test from "node:test"
import { versionIn } from "./new-version"

/** The first page as the build makes it. */
const html = (script: string, style: string, more = "") => `<!DOCTYPE html>
<html lang="en">
  <head>
    <link rel="icon" type="image/svg+xml" href="/favicon.svg?v=2" />
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
    <script type="module" crossorigin src="/assets/${script}.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/${style}.css">${more}
  </head>
  <body><div id="root"></div></body>
</html>`

test("the version of the page is the names of its first two files", () => {
  const now = versionIn(html("index-oWgfeos8", "index-BFCM7pv5"))
  assert.ok(now)
  assert.equal(versionIn(html("index-oWgfeos8", "index-BFCM7pv5")), now)
  assert.notEqual(versionIn(html("index-BEaVGy1Y", "index-BFCM7pv5")), now, "other program")
  assert.notEqual(versionIn(html("index-oWgfeos8", "index-BoMIH51n")), now, "only the colours are new")
  assert.notEqual(versionIn(html("index-o_gf-os8", "index-BFCM7pv5")), now, "every sign of a name counts")
})

test("what the browser adds while the pages are opened is no new version", () => {
  const added = `<link rel="modulepreload" as="script" crossorigin href="/assets/index-Cu1XvOL3.js"><link rel="stylesheet" crossorigin href="/assets/places-DHw7P1YB.css">`
  assert.equal(
    versionIn(html("index-oWgfeos8", "index-BFCM7pv5", added)),
    versionIn(html("index-oWgfeos8", "index-BFCM7pv5")),
  )
})

test("an answer that is not our page has no version", () => {
  for (const other of ["", "Bad gateway", "<html><body>Sign in to the Wi-Fi</body></html>"])
    assert.equal(versionIn(other), null)
  const developer = `<html><head></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>`
  assert.equal(versionIn(developer), null, "on the computer of a developer nothing has to be loaded")
})
