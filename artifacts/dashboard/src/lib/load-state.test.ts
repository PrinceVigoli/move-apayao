import assert from "node:assert/strict"
import test from "node:test"
import { loadState } from "./load-state"

const query = { data: undefined as unknown, isError: false, errorUpdateCount: 0 }

test("before the first answer a page is loading; with an answer it is ready", () => {
  assert.equal(loadState(query), "loading")
  assert.equal(loadState({ ...query, data: { items: [] } }), "ready")
})

test("no answer at all is a failure", () => {
  assert.equal(loadState({ ...query, isError: true, errorUpdateCount: 1 }), "failed")
})

test("a new try after a failure still reads as failed, so the page does not flicker while the server is away", () => {
  assert.equal(loadState({ ...query, errorUpdateCount: 3 }), "failed")
})

test("an earlier answer stays, and is called old while newer ones do not come", () => {
  assert.equal(loadState({ ...query, data: 0, isError: true, errorUpdateCount: 1 }), "old")
  assert.equal(loadState({ ...query, data: 0, errorUpdateCount: 2 }), "ready", "the newest try worked")
})
