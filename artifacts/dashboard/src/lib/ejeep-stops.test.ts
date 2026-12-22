import assert from "node:assert/strict"
import test from "node:test"
import {
  DEFAULT_LIMITS,
  addExistingPlace,
  addNewPlace,
  changeLines,
  changedDirections,
  countsFor,
  departureEffectLines,
  keptBreakdown,
  orderChanges,
  removedStops,
  restoreStop,
  draftFromService,
  isDraftChanged,
  moveStop,
  parsePinInput,
  removeStop,
  renamePlace,
  reusablePlaces,
  savedText,
  setPlacePin,
  sharedPlaceIds,
  summariseChanges,
  toRequestBody,
  validateDraft,
  type StopsDraft,
} from "./ejeep-stops"

const BOUNDS = { minLat: 17.5, maxLat: 18.7, minLon: 120.6, maxLon: 121.8 }

// The production stops (pins on capitol and asc only).
const SERVICE = {
  outboundStops: [
    { key: "pudtol_market", name: "Pudtol Public Market" },
    { key: "dagupan_gym", name: "Dagupan Gym" },
    { key: "luna_nhs", name: "Luna NHS" },
    { key: "capitol", name: "Capitol", lat: 18.3311841, lon: 121.372348 },
    { key: "asc", name: "Apayao State College", lat: 18.34, lon: 121.38 },
  ],
  returnStops: [
    { key: "asc", name: "Apayao State College", lat: 18.34, lon: 121.38 },
    { key: "tumog_nhs", name: "Tumog NHS" },
    { key: "dagupan_gym", name: "Dagupan Gym" },
    { key: "pudtol_market", name: "Pudtol Public Market" },
  ],
}

const names = (draft: StopsDraft, d: keyof StopsDraft) => draft[d].map((s) => s.name)
const valid = (draft: StopsDraft) => validateDraft(draft, DEFAULT_LIMITS, BOUNDS)
const byName = (draft: StopsDraft, d: keyof StopsDraft, name: string) => draft[d].find((s) => s.name === name)!

test("the draft of the stored stops is unchanged, valid and round-trips to the same body", () => {
  const draft = draftFromService(SERVICE)
  assert.equal(isDraftChanged(SERVICE, draft), false)
  assert.deepEqual(valid(draft).messages, [])
  const body = toRequestBody(draft, "v1")
  assert.equal(body.expectedVersion, "v1")
  assert.deepEqual(body.outboundStops, SERVICE.outboundStops)
  assert.deepEqual(body.returnStops, SERVICE.returnStops)
  assert.equal(summariseChanges(SERVICE, draft).count, 0)
})

test("a place in both directions is one place: rename and pin change both lists", () => {
  let draft = draftFromService(SERVICE)
  const gym = byName(draft, "outboundStops", "Dagupan Gym")
  assert.ok(sharedPlaceIds(draft).has(gym.placeId))
  assert.ok(!sharedPlaceIds(draft).has(byName(draft, "outboundStops", "Luna NHS").placeId))

  draft = renamePlace(draft, gym.placeId, "Dagupan  Gymnasium ")
  draft = setPlacePin(draft, gym.placeId, { lat: 18.25123456789, lon: 121.3712345678 })
  const out = draft.outboundStops[1]!
  const back = draft.returnStops[2]!
  assert.equal(out.name, "Dagupan  Gymnasium ")
  assert.equal(back.name, "Dagupan  Gymnasium ")
  assert.deepEqual([out.lat, out.lon], [18.2512346, 121.3712346])
  assert.deepEqual([back.lat, back.lon], [18.2512346, 121.3712346])

  const body = toRequestBody(draft, "v1")
  assert.deepEqual(body.outboundStops[1], { key: "dagupan_gym", name: "Dagupan Gymnasium", lat: 18.2512346, lon: 121.3712346 })
  assert.deepEqual(body.returnStops[2], body.outboundStops[1])

  draft = setPlacePin(draft, gym.placeId, null)
  assert.equal(draft.returnStops[2]!.lat, null)
  assert.equal(toRequestBody(draft, "v1").returnStops[2]!.lat, undefined)
})

test("whitespace-only renames are not a change", () => {
  const draft = draftFromService(SERVICE)
  const luna = byName(draft, "outboundStops", "Luna NHS")
  const edited = renamePlace(draft, luna.placeId, "  Luna   NHS ")
  assert.equal(isDraftChanged(SERVICE, edited), false)
})

test("move, remove and add keep the list consistent", () => {
  let draft = draftFromService(SERVICE)
  draft = moveStop(draft, "outboundStops", 2, -1)
  assert.deepEqual(names(draft, "outboundStops").slice(0, 3), ["Pudtol Public Market", "Luna NHS", "Dagupan Gym"])
  assert.equal(moveStop(draft, "outboundStops", 0, -1), draft, "moving the first stop up is a no-op")
  assert.equal(moveStop(draft, "outboundStops", 4, 1), draft, "moving the last stop down is a no-op")

  draft = removeStop(draft, "returnStops", 1)
  assert.deepEqual(names(draft, "returnStops"), ["Apayao State College", "Dagupan Gym", "Pudtol Public Market"])

  const added = addNewPlace(draft, "outboundStops", { name: " Luna  Town Hall ", pin: null }, 3)
  draft = added.draft
  assert.equal(added.stop.key, null)
  assert.equal(draft.outboundStops[3]!.name, "Luna Town Hall")
  assert.equal(addNewPlace(draft, "outboundStops", { name: "End", pin: null }).draft.outboundStops.at(-1)!.name, "End")
  assert.equal(isDraftChanged(SERVICE, draft), true)
})

test("reusing a place from the other direction keeps its key; a reused new place stays linked", () => {
  let draft = draftFromService(SERVICE)
  // Only places missing from this direction are offered.
  assert.deepEqual(reusablePlaces(draft, "returnStops").map((s) => s.name), ["Luna NHS", "Capitol"])
  assert.deepEqual(reusablePlaces(draft, "outboundStops").map((s) => s.name), ["Tumog NHS"])

  const capitol = reusablePlaces(draft, "returnStops").find((s) => s.name === "Capitol")!
  draft = addExistingPlace(draft, "returnStops", capitol.placeId, 1)!.draft
  assert.deepEqual(toRequestBody(draft, "v").returnStops[1], { key: "capitol", name: "Capitol", lat: 18.3311841, lon: 121.372348 })
  assert.equal(addExistingPlace(draft, "returnStops", capitol.placeId), null, "already in this direction")

  const hall = addNewPlace(draft, "outboundStops", { name: "Luna Town Hall", pin: { lat: 18.3, lon: 121.37 } }, 3)
  draft = hall.draft
  draft = addExistingPlace(draft, "returnStops", hall.stop.placeId, 2)!.draft
  draft = renamePlace(draft, hall.stop.placeId, "Luna Municipal Hall")
  const body = toRequestBody(draft, "v")
  assert.deepEqual(body.outboundStops[3], { name: "Luna Municipal Hall", lat: 18.3, lon: 121.37 })
  assert.deepEqual(body.returnStops[2], body.outboundStops[3], "same name and pin, so the server shares one key")
})

test("validation mirrors the server rules and names direction and stop", () => {
  let draft = draftFromService(SERVICE)
  const luna = byName(draft, "outboundStops", "Luna NHS")

  // Empty and too long names.
  let issues = valid(renamePlace(draft, luna.placeId, "   "))
  assert.equal(issues.stops[luna.id], "Enter a name.")
  assert.deepEqual(issues.messages, ["Outbound stop 3: Enter a name."])
  issues = valid(renamePlace(draft, luna.placeId, "x".repeat(121)))
  assert.match(issues.stops[luna.id]!, /at most 120 characters/)

  // Same name twice in a row, and further apart (case-insensitive).
  issues = valid(renamePlace(draft, luna.placeId, "dagupan gym"))
  assert.match(issues.stops[luna.id]!, /same stop as stop 2 just before it/)
  issues = valid(renamePlace(draft, luna.placeId, "PUDTOL public market"))
  assert.match(issues.stops[luna.id]!, /Stop 1 already has this name/)

  // Same pin as the stop before it.
  issues = valid(setPlacePin(draft, luna.placeId, { lat: 18.3311841, lon: 121.372348 }))
  const capitol = byName(draft, "outboundStops", "Capitol")
  assert.match(issues.stops[capitol.id]!, /same map pin as stop 3/)

  // Pin outside the service area.
  issues = valid(setPlacePin(draft, luna.placeId, { lat: 0, lon: 0 }))
  assert.match(issues.stops[luna.id]!, /outside the Apayao service area/)

  // Too few stops.
  draft = removeStop(removeStop(removeStop(draft, "returnStops", 0), "returnStops", 0), "returnStops", 0)
  issues = valid(draft)
  assert.equal(issues.directions.returnStops, "Add at least 2 stops.")
  assert.deepEqual(issues.messages, ["Return: Add at least 2 stops."])
})

test("a place repeated in one direction is refused", () => {
  let draft = draftFromService(SERVICE)
  const gym = draft.outboundStops[1]!
  // Simulate a duplicate occurrence (the UI never offers this).
  draft = { ...draft, outboundStops: [...draft.outboundStops, { ...gym, id: "dup" }] }
  assert.match(valid(draft).stops.dup!, /Already stop 2 in this direction/)
})

test("typed coordinates: both, neither, or a clear error", () => {
  assert.deepEqual(parsePinInput("", " "), { pin: null })
  assert.deepEqual(parsePinInput("18.3", "121.37"), { pin: { lat: 18.3, lon: 121.37 } })
  assert.ok("error" in parsePinInput("18.3", ""))
  assert.ok("error" in parsePinInput("north", "121"))
})

test("the change summary lists additions, removals, moves, renames and pins", () => {
  let draft = draftFromService(SERVICE)
  // Swap Dagupan Gym and Luna NHS: only one of the two is reported as moved.
  draft = moveStop(draft, "outboundStops", 2, -1)
  draft = removeStop(draft, "returnStops", 1) // Tumog NHS
  draft = addNewPlace(draft, "outboundStops", { name: "Luna Town Hall", pin: null }, 3).draft
  const capitol = byName(draft, "outboundStops", "Capitol")
  draft = addExistingPlace(draft, "returnStops", capitol.placeId, 1)!.draft
  draft = renamePlace(draft, byName(draft, "outboundStops", "Pudtol Public Market").placeId, "Pudtol Market")
  draft = setPlacePin(draft, byName(draft, "outboundStops", "Dagupan Gym").placeId, { lat: 18.25, lon: 121.37 })
  draft = setPlacePin(draft, capitol.placeId, { lat: 18.332, lon: 121.373 })
  draft = setPlacePin(draft, byName(draft, "outboundStops", "Apayao State College").placeId, null)

  const summary = summariseChanges(SERVICE, draft)
  assert.deepEqual(summary.directions.outboundStops, { added: ["Luna Town Hall"], removed: [], moved: [{ name: "Dagupan Gym", position: 3 }] })
  assert.deepEqual(summary.directions.returnStops, { added: ["Capitol"], removed: ["Tumog NHS"], moved: [] })
  assert.deepEqual(summary.renamed, [{ from: "Pudtol Public Market", to: "Pudtol Market" }])
  assert.deepEqual(summary.pinsAdded, ["Dagupan Gym"])
  assert.deepEqual(summary.pinsMoved, ["Capitol"])
  assert.deepEqual(summary.pinsCleared, ["Apayao State College"])
  assert.equal(summary.count, 8)
  assert.deepEqual(changeLines(summary), [
    "Pudtol → ASC: added Luna Town Hall",
    "Pudtol → ASC: moved Dagupan Gym to stop 3",
    "ASC → Pudtol: added Capitol",
    "ASC → Pudtol: removed Tumog NHS",
    'Renamed "Pudtol Public Market" to "Pudtol Market"',
    "Map pin added: Dagupan Gym",
    "Map pin moved: Capitol",
    "Map pin removed: Apayao State College",
  ])
  assert.deepEqual(changedDirections(SERVICE, draft), ["outboundStops", "returnStops"])
  assert.deepEqual(orderChanges(SERVICE, draft)[1], {
    direction: "returnStops",
    before: ["Apayao State College", "Tumog NHS", "Dagupan Gym", "Pudtol Public Market"],
    after: ["Apayao State College", "Capitol", "Dagupan Gym", "Pudtol Market"],
  })
})

test("moving one stop from the end to the start reports just that stop", () => {
  let draft = draftFromService(SERVICE)
  for (let i = 4; i > 0; i--) draft = moveStop(draft, "outboundStops", i, -1)
  assert.deepEqual(summariseChanges(SERVICE, draft).directions.outboundStops.moved, [{ name: "Apayao State College", position: 1 }])
  assert.deepEqual(changedDirections(SERVICE, draft), ["outboundStops"], "the return list is untouched")
})

test("a removed saved stop can be restored with its key and pin, near its old place", () => {
  let draft = draftFromService(SERVICE)
  draft = removeStop(draft, "outboundStops", 3) // Capitol (pinned, outbound only)
  draft = removeStop(draft, "outboundStops", 1) // Dagupan Gym (both directions)
  assert.deepEqual(removedStops(SERVICE, draft, "outboundStops").map((s) => s.key), ["dagupan_gym", "capitol"])
  assert.deepEqual(removedStops(SERVICE, draft, "returnStops"), [])

  const capitol = restoreStop(SERVICE, draft, "outboundStops", "capitol")!
  assert.equal(capitol.position, 2, "after Luna NHS, the saved stop before it")
  assert.deepEqual(
    { key: capitol.stop.key, name: capitol.stop.name, lat: capitol.stop.lat, lon: capitol.stop.lon },
    { key: "capitol", name: "Capitol", lat: 18.3311841, lon: 121.372348 },
  )
  draft = capitol.draft

  // A shared place takes its current name and pin from the other direction.
  draft = renamePlace(draft, byName(draft, "returnStops", "Dagupan Gym").placeId, "Dagupan Gymnasium")
  const gym = restoreStop(SERVICE, draft, "outboundStops", "dagupan_gym")!
  assert.equal(gym.position, 1)
  assert.equal(gym.stop.name, "Dagupan Gymnasium")
  draft = gym.draft
  assert.ok(sharedPlaceIds(draft).has(gym.stop.placeId))
  assert.deepEqual(draft.outboundStops.map((s) => s.key), ["pudtol_market", "dagupan_gym", "luna_nhs", "capitol", "asc"])
  assert.equal(restoreStop(SERVICE, draft, "outboundStops", "capitol"), null, "already back")
  assert.deepEqual(summariseChanges(SERVICE, draft).directions.outboundStops, { added: [], removed: [], moved: [] })
})

test("effect and result texts", () => {
  const byDirection = {
    outboundStops: { willUpdate: 12, willKeep: 3, withReservations: 2 },
    returnStops: { willUpdate: 10, willKeep: 1, withReservations: 1 },
  }
  let draft = draftFromService(SERVICE)
  draft = removeStop(draft, "outboundStops", 2) // Luna NHS
  const summary = summariseChanges(SERVICE, draft)
  assert.deepEqual(countsFor(byDirection, ["outboundStops"]), byDirection.outboundStops)
  assert.equal(keptBreakdown(byDirection.outboundStops), "2 booked, 1 under way or leaving now")
  assert.deepEqual(departureEffectLines(byDirection, ["outboundStops"], summary), [
    "12 upcoming departures with no bookings switch to the new stops.",
    "3 departures keep the old stops (2 booked, 1 under way or leaving now), so tickets and trip history stay valid.",
    "Pudtol → ASC: 3 booked or under-way departures still stop at Luna NHS. Tell the drivers.",
    "New bookings use the new stops right away, except on the departures that keep the old stops.",
    "Days not created yet use the new stops automatically.",
  ])
  assert.deepEqual(departureEffectLines({ ...byDirection, outboundStops: { willUpdate: 1, willKeep: 0, withReservations: 0 } }, ["outboundStops"], summary), [
    "1 upcoming departure with no bookings switches to the new stops.",
    "No departure keeps the old stops. New bookings use the new stops right away.",
    "Days not created yet use the new stops automatically.",
  ])
  assert.equal(
    savedText({ changed: true, departuresUpdated: 2, departuresKept: 1 }),
    "2 departures switched to the new stops. 1 departure kept the old stops because it has bookings or is under way. New days use the new stops.",
  )
  assert.equal(savedText({ changed: false, departuresUpdated: 0, departuresKept: 0 }), "Nothing changed: the stops already matched.")
})
