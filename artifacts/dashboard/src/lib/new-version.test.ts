import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { filesArrive, versionIn } from "./new-version"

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

test("the names are addresses that can be fetched, also when the page lies in a folder", () => {
  const page = html("index-oWgfeos8", "index-BFCM7pv5")
  assert.equal(versionIn(page), "/assets/index-oWgfeos8.js /assets/index-BFCM7pv5.css")
  assert.equal(
    versionIn(page.replaceAll("/assets/", "/admin/assets/")),
    "/admin/assets/index-oWgfeos8.js /admin/assets/index-BFCM7pv5.css",
  )
  assert.equal(versionIn(page.replace(/<link rel="stylesheet" crossorigin.*/, "")), "/assets/index-oWgfeos8.js")
})

test("a program that a browser add-on or another server puts into the page is not its version", () => {
  const page = html("index-oWgfeos8", "index-BFCM7pv5")
  const strange = [
    "chrome-extension://abcdefgh/assets/inject-12.js",
    "//cdn.example/assets/index-1.js",
    "https://cdn.example/assets/index-1.js",
  ]
  const first = strange.map((address) => `<script src="${address}"></script>`).join("")
  assert.equal(versionIn(first), null)
  assert.equal(versionIn(page.replace("<head>", `<head>${first}`)), versionIn(page))
})

test("files that do not come are no error: the page stays as it is", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("Failed to fetch")
  })
  assert.equal(await filesArrive("/assets/index-1.js /assets/index-1.css"), false)
})

test("the first page waits for nobody else: when Google's letters don't come, it must still show an SOS and ring", () => {
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8")
  assert.doesNotMatch(read("../index.css"), /@import\s+(url\()?['"]?https?:/)
  const styles = read("../../index.html").match(/<link[^>]*rel="stylesheet"[^>]*>/g) ?? []
  assert.ok(styles.length)
  for (const style of styles) assert.match(style, /media="print" onload="this\.media='all'"/)
  const family = /--app-font-sans: '([^']+)'/.exec(read("../index.css"))![1]!
  assert.match(styles.join(), new RegExp(`family=${family.replaceAll(" ", "\\+")}:`), "the letters that the page uses")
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
