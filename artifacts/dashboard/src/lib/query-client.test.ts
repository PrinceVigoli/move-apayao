import "../test-support/render"
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { onlineManager } from "@tanstack/react-query"
import { newQueryClient } from "./query-client"

after(() => onlineManager.setOnline(true))

test("the browser thinks there is no internet: a page learns after one more try that it can't be loaded, and does not wait in silence", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  onlineManager.setOnline(false)
  const client = newQueryClient()
  let asked = 0
  let end = "waits"
  void client
    .fetchQuery({
      queryKey: ["drivers"],
      queryFn: async () => {
        asked++
        throw new TypeError("Failed to fetch")
      },
    })
    .catch((error: Error) => (end = error.message))
  for (let second = 0; second < 3; second++) {
    await new Promise(setImmediate)
    t.mock.timers.tick(1_000)
  }
  await new Promise(setImmediate)
  assert.deepEqual([end, asked], ["Failed to fetch", 2])
  client.clear()
})

for (const [what, error, tries] of [
  ["the server starts again and the web server in front answers", Object.assign(new Error("502"), { status: 502 }), 4],
  ["nothing answers: each try takes half a minute", new TypeError("Network request failed"), 2],
] as const) {
  test(`a list is asked for ${tries} times before the page says that it can't be loaded (${what})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const client = newQueryClient()
    let asked = 0
    let end = "waits"
    void client
      .fetchQuery({
        queryKey: ["drivers"],
        queryFn: async () => {
          asked++
          throw error
        },
      })
      .catch(() => (end = "failed"))
    for (let second = 0; second < 10; second++) {
      await new Promise(setImmediate)
      t.mock.timers.tick(1_000)
    }
    assert.deepEqual([end, asked], ["failed", tries])
    client.clear()
  })
}

test("a change without internet fails at once: it must not be carried out hours later", async () => {
  onlineManager.setOnline(false)
  const client = newQueryClient()
  let sent = 0
  const change = client.getMutationCache().build(client, {
    mutationFn: async () => {
      sent++
      throw new TypeError("Failed to fetch")
    },
  })
  await assert.rejects(change.execute(undefined), /Failed to fetch/)
  assert.equal(sent, 1)
  client.clear()
})
