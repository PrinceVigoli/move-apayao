import assert from "node:assert/strict"
import test from "node:test"
import { placeWords } from "./sos-words"

const tumog = { name: "Tumog", municipality: "Luna", distanceM: 1_840, direction: "southwest" } as const

test("the place in words: near, in metres, in kilometres, or nothing", () => {
  assert.equal(placeWords(tumog), "About 1.8 km southwest of Tumog, Luna")
  assert.equal(placeWords({ ...tumog, distanceM: 0 }), "Near Tumog, Luna")
  assert.equal(placeWords({ ...tumog, distanceM: 150 }), "Near Tumog, Luna")
  assert.equal(placeWords({ ...tumog, distanceM: 151, direction: "north" }), "About 150 m north of Tumog, Luna")
  assert.equal(placeWords({ ...tumog, distanceM: 460 }), "About 450 m southwest of Tumog, Luna")
  assert.equal(placeWords({ ...tumog, distanceM: 974 }), "About 950 m southwest of Tumog, Luna")
  assert.equal(placeWords({ ...tumog, distanceM: 980 }), "About 1.0 km southwest of Tumog, Luna")
  assert.equal(placeWords({ ...tumog, distanceM: 5_000 }), "About 5.0 km southwest of Tumog, Luna")
  assert.equal(placeWords(null), null)
  assert.equal(placeWords(undefined), null)
})
