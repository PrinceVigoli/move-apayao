import assert from "node:assert/strict"
import { test } from "node:test"
import {
  addStop,
  draftFromPicker,
  draftFromRoute,
  endHint,
  etrikeChangeLines,
  isDraftChanged,
  metresBetween,
  moveStop,
  remoteState,
  removeStop,
  removedStops,
  removedStopsEffect,
  renameStop,
  restoreStop,
  setStopEnd,
  setStopPin,
  summariseEtrikeChanges,
  toReplaceBody,
  toStopInputs,
  validateEtrikeDraft,
} from "./etrike-stops"

const s = (id: number, sequence: number, name: string, lat: number, lon: number, isEnd = false, waitingCount = 0) =>
  ({ id, sequence, name, lat, lon, isEnd, directionLabel: "towards ASC Gate", waitingCount })
const route = { stops: [s(12, 2, "Luna Plaza", 18.32, 121.36), s(11, 1, "Pudtol Market", 18.3, 121.3), s(13, 3, "ASC Gate", 18.36, 121.4, true)] }

test("saved stops load in sequence order, unchanged, valid, and round-trip", () => {
  const draft = draftFromRoute(route)
  assert.deepEqual(draft.map((x) => x.stopId), [11, 12, 13])
  assert.equal(isDraftChanged(route, draft), false)
  assert.deepEqual(validateEtrikeDraft(draft).messages, [])
  assert.deepEqual(toReplaceBody(draft, 4), { expectedVersion: 4, stops: [
    { id: 11, name: "Pudtol Market", lat: 18.3, lon: 121.3, isEnd: false },
    { id: 12, name: "Luna Plaza", lat: 18.32, lon: 121.36, isEnd: false },
    { id: 13, name: "ASC Gate", lat: 18.36, lon: 121.4, isEnd: true } ] })
})

test("edits: whitespace renames are no change; ends, pins, moves and new stops are", () => {
  const d0 = draftFromRoute(route)
  assert.equal(isDraftChanged(route, renameStop(d0, d0[1]!.id, "  Luna   Plaza ")), false)
  assert.equal(isDraftChanged(route, setStopEnd(d0, d0[0]!.id, true)), true)
  const pinned = setStopPin(d0, d0[1]!.id, { lat: 18.123456789, lon: 121.987654321 })
  assert.deepEqual([pinned[1]!.lat, pinned[1]!.lon], [18.1234568, 121.9876543])
  assert.deepEqual(moveStop(d0, 2, -1).map((x) => x.stopId), [11, 13, 12])
  assert.equal(moveStop(d0, 0, -1), d0)
  const { draft: added } = addStop(d0, { name: "Tumog School", pin: { lat: 18.34, lon: 121.38 } }, 1)
  assert.deepEqual(toStopInputs(added)[1], { name: "Tumog School", lat: 18.34, lon: 121.38, isEnd: false })
  assert.deepEqual(draftFromPicker([{ name: "Stop 1", sequence: 1, lat: 18.1, lon: 121.1 }]).map((x) => [x.stopId, x.isEnd]), [[null, false]])
})

test("stop count, names, required pins and the service-area box", () => {
  const d0 = draftFromRoute(route)
  assert.deepEqual(validateEtrikeDraft(d0.slice(0, 1)).messages, ["Add at least 2 stops."])
  const many = Array.from({ length: 41 }, (_, i) => addStop([], { name: `S${i}`, pin: { lat: 17.6 + i * 0.01, lon: 121 } }).stop)
  assert.equal(validateEtrikeDraft(many).list, "Use at most 40 stops (now 41).")
  const unpinned = addStop(d0, { name: "Tumog School", pin: null }).draft
  assert.deepEqual(validateEtrikeDraft(unpinned).messages, ["Stop 4: Drop a map pin for this stop. E-trike stops need one."])
  assert.deepEqual(validateEtrikeDraft(renameStop(d0, d0[1]!.id, "  ")).messages, ["Stop 2: Enter a name."])
  assert.match(validateEtrikeDraft(setStopPin(d0, d0[1]!.id, { lat: 19, lon: 121.36 })).messages[0]!, /^Stop 2: This pin is outside the Apayao service area/)
  assert.deepEqual(validateEtrikeDraft(renameStop(d0, d0[2]!.id, "luna plaza")).messages,
    ["Stop 3: The same name as stop 2 just before it. Rename or remove one of them."])
})

test("stops within 60 m of the stop before, or of stop 1 at the end, are refused", () => {
  assert.equal(Math.round(metresBetween({ lat: 18.3, lon: 121.3 }, { lat: 18.3004, lon: 121.3 })), 44)
  const d0 = draftFromRoute(route)
  assert.deepEqual(validateEtrikeDraft(setStopPin(d0, d0[1]!.id, { lat: 18.3004, lon: 121.3 })).messages,
    ["Stop 2: Within 60 m of stop 1 just before it, so an e-trike reaching one reaches both. Move one pin or remove one stop."])
  const twin = addStop(d0, { name: "Pudtol Market (return)", pin: { lat: 18.3004, lon: 121.3 } }).draft
  assert.deepEqual(validateEtrikeDraft(twin).messages,
    ["Stop 4: Within 60 m of stop 1. The route returns to stop 1 by itself, so remove this stop."])
  // An out-and-back twin that is not next to its pair is allowed, even with the same name.
  const outAndBack = addStop(addStop(d0, { name: "Far End", pin: { lat: 18.4, lon: 121.45 } }).draft, { name: "Luna Plaza", pin: { lat: 18.3203, lon: 121.3603 } }).draft
  assert.deepEqual(validateEtrikeDraft(outAndBack).messages, [])
})

test("ends: a hint when none is marked; removed stops can be restored with their id", () => {
  const d0 = draftFromRoute(route)
  assert.equal(endHint(d0), null)
  assert.equal(endHint(setStopEnd(d0, d0[2]!.id, false)), 'No stop is marked as a route end. Passengers then see every stop as "towards ASC Gate".')
  assert.equal(endHint([]), null)
  const without = removeStop(d0, 1)
  assert.deepEqual(removedStops(route, without).map((x) => x.id), [12])
  const restored = restoreStop(route, without, 12)!
  assert.deepEqual([restored.position, restored.stop.stopId, restored.stop.name, restored.stop.isEnd], [1, 12, "Luna Plaza", false])
  assert.equal(restoreStop(route, d0, 12), null)
})

test("change summary: renames, pins and ends", () => {
  let d = draftFromRoute(route)
  d = renameStop(d, d[1]!.id, "Luna Town Plaza")
  d = setStopPin(d, d[1]!.id, { lat: 18.321, lon: 121.36 })
  d = setStopEnd(setStopEnd(d, d[0]!.id, true), d[2]!.id, false)
  const sum = summariseEtrikeChanges(route, d)
  assert.equal(sum.count, 4)
  assert.deepEqual(etrikeChangeLines(sum), ['Renamed "Luna Plaza" to "Luna Town Plaza"', "Map pin moved: Luna Town Plaza",
    "Marked as route end: Pudtol Market", "No longer a route end: ASC Gate"])
})
test("change summary: moves report the fewest stops; adds and removes", () => {
  const d0 = draftFromRoute(route)
  assert.deepEqual(etrikeChangeLines(summariseEtrikeChanges(route, moveStop(moveStop(d0, 2, -1), 1, -1))), ["Moved ASC Gate to stop 1"])
  const d = addStop(removeStop(d0, 1), { name: "Tumog School", pin: { lat: 18.34, lon: 121.38 } }).draft
  assert.deepEqual(etrikeChangeLines(summariseEtrikeChanges(route, d)), ["Added Tumog School", "Removed Luna Plaza"])
})
test("removing a stop tells its waiting passengers", () => {
  const waiting = (n: number) => ({ stops: route.stops.map((x) => (x.id === 12 ? { ...x, waitingCount: n } : x)) })
  const d = removeStop(draftFromRoute(route), 1)
  assert.equal(removedStopsEffect(waiting(3), d), "3 passengers waiting at the removed stops are told their wait ended.")
  assert.equal(removedStopsEffect(waiting(1), d), "1 passenger waiting at the removed stops is told their wait ended.")
  assert.equal(removedStopsEffect(waiting(0), d), "No one is waiting at the removed stops.")
  assert.equal(removedStopsEffect(route, draftFromRoute(route)), null)
})
test("a newer saved version never replaces unsaved edits", () => {
  assert.equal(remoteState(4, 4, true), "same")
  assert.equal(remoteState(4, 5, false), "follow")
  assert.equal(remoteState(4, 5, true), "stale")
  // Just after this admin's own save the polled list is one version behind the base.
  assert.equal(remoteState(5, 4, false), "same")
  assert.equal(remoteState(5, 4, true), "same")
})
