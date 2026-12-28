import assert from "node:assert/strict"
import test from "node:test"
import { stopsSaveError } from "./stops-save-error"

test("only the answer got lost: the stops may be saved, so nobody says that they are not", () => {
  for (const error of [new TypeError("Failed to fetch"), null, undefined]) {
    assert.deepEqual(stopsSaveError(error, "x"), {
      title: "It is not sure that the stops were saved",
      text: "The server did not answer. What you typed is still here: check your connection and save again. If the page then says that the stops were changed, that was probably your first save.",
    })
  }
})

test("the server broke down, maybe after it saved the stops: nobody says that they are not saved", () => {
  for (const status of [500, 502]) {
    assert.deepEqual(stopsSaveError({ status }, "The server has a problem. Try again in a moment."), {
      title: "It is not sure that the stops were saved",
      text: "The server has a problem. Try again in a moment.",
    })
  }
})

test("the server said no: the stops were not saved, and why", () => {
  for (const status of [400, 403]) {
    assert.deepEqual(stopsSaveError({ status }, "Add at least 2 stops."), { title: "The stops were not saved", text: "Add at least 2 stops." })
  }
})
