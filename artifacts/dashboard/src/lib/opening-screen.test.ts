import "../test-support/render"
import { mount, page } from "../test-support/mount"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { act, createElement, useLayoutEffect, useState } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { openingFirst } from "../../opening-first"
import { MoveSign } from "../components/move-sign"
import { versionIn } from "./new-version"
import { updateOpeningScreen } from "./opening-screen"

const { FullScreenLoading } = await import("../components/query-state")

const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8")
const opening = html.slice(html.indexOf('<div id="opening"'), html.indexOf('<div id="root">'))

test("the opening screen stands in the first page itself, before the program and without needing another file", () => {
  assert.match(opening, /^<div id="opening" role="status">[^]*<\/div>\s*$/)
  assert.doesNotMatch(opening, /\b(src|href)=|url\(/)
  const words = opening
    .replace(/<[^>]+>/g, "|")
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean)
  assert.deepEqual(words, [
    "Opening the admin page…",
    "This takes longer than usual.",
    "Check the internet of this computer.",
    "Try again",
    "This computer can't ring for an SOS until the page is open.",
  ])
  assert.match(opening, /aria-label="MOVE Apayao"/)
  assert.match(opening, /<button type="button" onclick="location\.reload\(\)">/)
})

test("its sign is the one of the menu: a new logo must not forget it", () => {
  const shapes = (svg: string) => svg.replace(/^[^]*?<svg[^>]*>/, "").replace(/<\/svg>[^]*$/, "")
  const still = shapes(opening)
    .replace(/<circle class="ride[^>]*\/>/g, "")
    .replace(/>\s+</g, "><")
    .trim()
  assert.equal(still, shapes(renderToStaticMarkup(createElement(MoveSign))).replace(/><\/(rect|path|circle)>/g, "/>"))
})

test("the dot rides on the road of the sign, and from the first moment: Chrome and Edge move a drawing itself only when every file has come", () => {
  assert.doesNotMatch(opening, /<(animate|set)/i)
  const road = /<path d="M236 700(L[^"]+)L788 730"/.exec(opening)?.[1]
  assert.ok(road)
  assert.ok(html.includes(`offset-path: path("M230 706${road}L794 744")`))
  assert.match(html, /@media \(prefers-reduced-motion: reduce\) \{ #opening \.ride \{ display: none \} \}/)
})

test("with the contrast colours of Windows the name has the colour of the words: a drawing would keep its own on a dark ground", () => {
  assert.match(html, /@media \(forced-colors: active\) \{ #opening \.name path \{ fill: CanvasText \} \}/)
})

/** The screen in the page of this test, and how often it went and came. */
function aScreen() {
  const seen = { gone: 0, back: 0 }
  const screen = {
    isConnected: true,
    remove() {
      screen.isConnected = false
      seen.gone++
    },
  }
  Object.assign(page, {
    getElementById: (id: string) => (id === "opening" && screen.isConnected ? screen : null),
    body: {
      prepend(node: unknown) {
        assert.equal(node, screen)
        screen.isConnected = true
        seen.back++
      },
    },
  })
  return { screen, seen }
}

test("it stays while somebody waits for the whole page, and its movement does not begin again in between", async (t) => {
  const { screen, seen } = aScreen()
  let goTo!: (step: string) => Promise<void>
  const Session = () => createElement(FullScreenLoading)
  function App() {
    const [step, setStep] = useState("the session is asked")
    goTo = (next) => act(async () => setStep(next))
    useLayoutEffect(updateOpeningScreen, [])
    if (step === "the session is asked") return createElement(Session)
    return step === "the code of the sign-in page comes" ? createElement(FullScreenLoading) : null
  }
  const end = await mount(createElement(App))
  t.after(end)
  assert.deepEqual([screen.isConnected, seen], [true, { gone: 0, back: 0 }])
  await goTo("the code of the sign-in page comes")
  assert.deepEqual([screen.isConnected, seen], [true, { gone: 0, back: 0 }])
  await goTo("the page is there")
  assert.deepEqual([screen.isConnected, seen], [false, { gone: 1, back: 0 }])
  // Somebody signs out.
  await goTo("the code of the sign-in page comes")
  assert.deepEqual([screen.isConnected, seen], [true, { gone: 1, back: 1 }])
  await goTo("the page is there")
  assert.deepEqual([screen.isConnected, seen], [false, { gone: 2, back: 1 }])
})

test("it goes also when nobody ever waited: the page broke in its first moment and says so itself", async (t) => {
  const { screen } = aScreen()
  const fresh = (await import("./opening-screen?tab=2" as string)) as typeof import("./opening-screen")
  t.after(
    await mount(
      createElement(function App() {
        useLayoutEffect(fresh.updateOpeningScreen, [])
        return null
      }),
    ),
  )
  assert.equal(screen.isConnected, false)
})

/** The first page as Vite builds it. */
const built = `<!DOCTYPE html>
<html lang="en">
  <head>
    <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans&display=swap" rel="stylesheet" media="print" onload="this.media='all'">
    <script type="module" crossorigin src="/assets/index-oWgfeos8.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/index-BFCM7pv5.css">
  </head>
  <body>
    <div id="opening"></div>
    <div id="root"></div>
  </body>
</html>`

test("the big style sheet does not keep the opening screen away: it is used below it, and the program still waits for it", () => {
  const first = openingFirst(built)
  const [head, body] = first.split("<body>") as [string, string]
  assert.doesNotMatch(head.replace(/<link[^>]*media="print"[^>]*>/, ""), /rel="stylesheet"/)
  assert.match(head, /<link rel="preload" as="style" crossorigin href="\/assets\/index-BFCM7pv5\.css">/)
  assert.match(
    body,
    /<div id="root"><\/div>\s*<link rel="stylesheet" crossorigin href="\/assets\/index-BFCM7pv5\.css">\s*<\/body>/,
  )
  // An open page reads its own version in its head, and the newest one in what the server sends.
  assert.equal(versionIn(head), versionIn(built))
  assert.equal(versionIn(first), versionIn(built))
})

test("a build without that style sheet in the head ends with an error: the page would be white again", () => {
  assert.throws(() => openingFirst(first(built)), /style sheet/)
  function first(page: string) {
    return page.replace(/<link rel="stylesheet" crossorigin[^>]*>/, "")
  }
})
