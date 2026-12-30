import assert from "node:assert/strict"
import test from "node:test"
import { approvalErrorCopy, approvalReasonValid, singleFlight } from "./driver-approval"

const province = { provincial: true }
const town = { provincial: false }

test("409 with activeRunId names the e-jeep trip, with its number on the page E-jeep", () => {
  const copy = approvalErrorCopy({ status: 409, data: { error: "x", activeRunId: 42 } }, town)
  assert.equal(copy.title, "E-jeep trip in progress")
  assert.match(copy.description, /on E-jeep trip #42\. You can revoke access once it has ended\./)
})

test("409 with activeTripId names the trip and never points at a force-close control", () => {
  const p = approvalErrorCopy({ status: 409, data: { activeTripId: 7 } }, province)
  assert.equal(p.title, "Driver is on an active trip")
  assert.match(p.description, /trip #7/)
  assert.doesNotMatch(p.description, /force-close/i)
  assert.match(p.description, /ask the technical team/)
  const m = approvalErrorCopy({ status: 409, data: { activeTripId: 7 } }, town)
  assert.doesNotMatch(m.description, /force-close/i)
  assert.match(m.description, /provincial office/)
})

test("409 with activeWalkUpId names the ride from the road, for both roles", () => {
  for (const options of [province, town]) {
    const copy = approvalErrorCopy({ status: 409, data: { activeWalkUpId: "9" } }, options)
    assert.equal(copy.title, "A ride from the road has not ended")
    assert.match(copy.description, /a ride from the road that has not ended \(#9\)/)
    assert.doesNotMatch(copy.description, /force-close|walk-up/i)
  }
  assert.match(approvalErrorCopy({ status: 409, data: { activeWalkUpId: 9 } }, province).description, /ask the technical team/)
  assert.match(approvalErrorCopy({ status: 409, data: { activeWalkUpId: 9 } }, town).description, /provincial office/)
})

test("run wins over trip when both ids are present", () => {
  const copy = approvalErrorCopy({ status: 409, data: { activeRunId: 1, activeTripId: 2 } }, province)
  assert.equal(copy.title, "E-jeep trip in progress")
})

test("other 409s fall back to the server message", () => {
  const copy = approvalErrorCopy({ status: 409, data: { error: "Only pending applications can be rejected" } }, province)
  assert.equal(copy.description, "Only pending applications can be rejected")
  const bare = approvalErrorCopy({ status: 409, data: null }, province)
  assert.match(bare.description, /Refresh/)
})

test("404 and 403 have their own copy; anything else uses the server's sentence or plain words", () => {
  assert.equal(approvalErrorCopy({ status: 404, data: { error: "Driver application not found" } }, town).title, "Driver not found")
  assert.equal(approvalErrorCopy({ status: 403, data: {} }, town).title, "Not allowed")
  const away = "The server did not answer. Check your connection and try again."
  assert.equal(approvalErrorCopy(new TypeError("Failed to fetch"), town).description, away)
  assert.equal(approvalErrorCopy(null, town).description, away)
  assert.equal(
    approvalErrorCopy(Object.assign(new Error("HTTP 502 Bad Gateway: <html>"), { status: 502, data: "<html>" }), town).description,
    "The server has a problem. Try again in a moment.",
  )
  assert.equal(approvalErrorCopy({ status: 500, data: { error: "Boom" } }, town).description, "Boom")
  assert.equal(approvalErrorCopy(null, town).title, "It is not sure that the driver's access was changed")
  assert.equal(approvalErrorCopy({ status: 429, data: null }, town).title, "Could not update driver access")
})

test("a reason of 10+ characters is needed to reject or revoke, not to approve", () => {
  assert.ok(approvalReasonValid("approved", ""))
  assert.ok(!approvalReasonValid("revoked", "  short   "))
  assert.ok(approvalReasonValid("rejected", "Licence has expired"))
})

test("singleFlight sends one request for a double click, and allows a later retry", async () => {
  let calls = 0
  let release!: () => void
  const send = singleFlight(async (n: number) => {
    calls += 1
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return n
  })
  const a = send(1)
  const b = send(2)
  assert.equal(a, b)
  release()
  assert.equal(await a, 1)
  assert.equal(calls, 1)
  const c = send(3)
  release()
  assert.equal(await c, 3)
  assert.equal(calls, 2)
})

test("singleFlight clears after a failure", async () => {
  let calls = 0
  const send = singleFlight(async () => {
    calls += 1
    if (calls === 1) throw new Error("fail")
    return "ok"
  })
  await assert.rejects(send(), /fail/)
  assert.equal(await send(), "ok")
  assert.equal(calls, 2)
})
