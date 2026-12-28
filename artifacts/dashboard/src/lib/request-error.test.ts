import assert from "node:assert/strict"
import test from "node:test"
import { requestErrorText } from "./request-error"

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
