import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import test from "node:test"
import { failedTitle, givesUp, isListFromBefore, requestErrorText } from "./request-error"

test("the server's own sentence is shown", () => {
  assert.equal(requestErrorText({ status: 409, data: { error: "This SOS is already closed." } }), "This SOS is already closed.")
  const noRoad = "A road-following route could not be verified, so the loop was not published."
  assert.equal(requestErrorText({ status: 503, data: { error: noRoad } }), noRoad)
})

test("a fault that the server did not expect is said in our own words", () => {
  assert.equal(requestErrorText({ status: 500, data: { error: "Internal server error" } }), "The server has a problem. Try again in a moment.")
})

test("a server in trouble is told from one that did not answer", () => {
  // A proxy in front of the server answers with a page, not with a sentence.
  for (const data of ["<html>Bad gateway</html>", null, { error: "" }, { error: { code: 1 } }]) {
    assert.equal(requestErrorText({ status: 502, data }), "The server has a problem. Try again in a moment.")
  }
  for (const error of [new TypeError("Failed to fetch"), null, undefined]) {
    assert.equal(requestErrorText(error), "The server did not answer. Check your connection and try again.")
  }
})

test("a change without an answer is given up after 20 seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const asked: unknown[] = []
  let signal!: AbortSignal
  const change = givesUp((town: string, options: { signal: AbortSignal }) => {
    asked.push(town)
    signal = options.signal
    return new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
  })
  const answer = change("Flora").then(() => "saved", (error: unknown) => failedTitle(error, "No", "it was saved"))
  t.mock.timers.tick(19_999)
  assert.deepEqual([asked, signal.aborted], [["Flora"], false])
  t.mock.timers.tick(1)
  assert.equal(await answer, "It is not sure that it was saved")

  assert.equal(await givesUp(async (town: string) => `saved: ${town}`)("Luna"), "saved: Luna")
})

/** A change that no window waits for. */
const NOT_FROM_A_WINDOW = ["useAcknowledgeTrackerAlert"]

test("a window that waits for an answer covers the red SOS bar: no change that is sent from one waits a whole minute", () => {
  const generated = readFileSync(new URL("../../../../lib/api-client-react/src/generated/api.ts", import.meta.url), "utf8")
  const changes = new Set([...generated.matchAll(/^export const (use\w+) = (?:(?!^export )[\s\S])*?UseMutationResult</gm)].map(([, hook]) => hook!))
  assert.ok(changes.size > 100, `${changes.size} changes found`)
  const found: string[] = []
  for (const folder of ["components", "pages"]) {
    for (const file of readdirSync(new URL(`../${folder}/`, import.meta.url), { encoding: "utf8" })) {
      if (!file.endsWith(".tsx")) continue
      const source = readFileSync(new URL(`../${folder}/${file}`, import.meta.url), "utf8")
      if (!/<(Alert)?Dialog\b/.test(source)) continue
      for (const [, hook, rest] of source.matchAll(/= (use\w+)\((?=(.*(?:\r?\n.*){3}))/g)) {
        if (!changes.has(hook!) || NOT_FROM_A_WINDOW.includes(hook!)) continue
        found.push(hook!)
        assert.match(rest!, /^\{\s*mutation: \{\s*mutationFn: givesUp\(/, `${file}: ${hook}`)
      }
    }
  }
  assert.equal(found.length, 22, found.join())
})

test("a list is from before the lost answer until it was read again, whatever the clock of the computer does meanwhile", () => {
  assert.equal(isListFromBefore(undefined, { dataUpdatedAt: 1_000 }), false, "no answer was lost")
  assert.equal(isListFromBefore(1_000, { dataUpdatedAt: 1_000 }), true)
  assert.equal(isListFromBefore(0, { dataUpdatedAt: 0 }), true, "never loaded")
  assert.equal(isListFromBefore(1_000, { dataUpdatedAt: 2_000 }), false)
  assert.equal(isListFromBefore(3_600_000, { dataUpdatedAt: 2_000 }), false, "the clock was an hour fast and was put right")
})

test("'could not' is only said when the server said no: without an answer the change may be saved", () => {
  const title = (error: unknown) => failedTitle(error, "Could not change the town", "the town was changed")
  for (const status of [400, 403, 404, 409, 429]) assert.equal(title({ status }), "Could not change the town")
  for (const error of [new TypeError("Failed to fetch"), null, { status: 500 }, { status: 502 }]) {
    assert.equal(title(error), "It is not sure that the town was changed")
  }
})
