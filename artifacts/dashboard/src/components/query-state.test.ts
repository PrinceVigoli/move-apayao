import { elementsIn, textOf } from "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"

test("a failed list is read out once, not again at each new try", async () => {
  const { ErrorState } = await import("./query-state")
  // A screen reader reads a "role=alert" as a whole when anything inside it changes.
  const readOut = (retrying: boolean) =>
    elementsIn(ErrorState({ title: "The list is not up to date", message: "The page keeps trying.", onRetry: () => {}, retrying }))
      .filter((el) => el.props.role === "alert")
      .map((el) => textOf(el))
  assert.deepEqual(readOut(false), ["The list is not up to dateThe page keeps trying."])
  assert.deepEqual(readOut(true), readOut(false))
})
