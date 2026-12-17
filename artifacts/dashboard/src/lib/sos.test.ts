import assert from "node:assert/strict"
import test from "node:test"
import {
  LOCATION_UNKNOWN,
  SOS_MAP_ZOOM,
  SOS_REPEAT_MS,
  sosRepeatDue,
  feedHealth,
  sosMapView,
  sosPollDue,
  canResolveSos,
  canSeeSos,
  detectNewSos,
  formatAccuracy,
  formatLocationAge,
  formatSosPosition,
  latestPointAccuracy,
  minutesAgo,
  parseSosId,
  sosActionErrorCopy,
  sosActionSuccessCopy,
  sosAnnouncement,
  sosBannerLine,
  sosBannerState,
  sosDetailId,
  sosDetailPath,
  sosSoundDecision,
  sosTime,
  sosTitle,
  trailPath,
  type SosLike,
} from "./sos"

function sos(id: number, overrides: Partial<SosLike> = {}): SosLike {
  return {
    id,
    status: "open",
    createdAt: "2026-12-17T02:00:00Z",
    driver: { name: `Driver ${id}` },
    plate: `ABC ${id}`,
    acknowledgedBy: null,
    cancelledByReporter: false,
    ...overrides,
  }
}

const SERVER = "2026-12-17T02:05:30Z"

// --- roles -----------------------------------------------------------------

test("who sees SOS and who may resolve", () => {
  for (const role of ["admin", "superadmin", "municipal_admin"]) assert.equal(canSeeSos(role), true, role)
  for (const role of ["developer", "driver", "passenger", null, undefined]) assert.equal(canSeeSos(role), false, String(role))
  assert.equal(canResolveSos("admin"), true)
  assert.equal(canResolveSos("superadmin"), true)
  assert.equal(canResolveSos("municipal_admin"), false, "resolve is provincial only")
  assert.equal(canResolveSos("developer"), false)
})

test("SOS detail paths round-trip; only positive integer ids", () => {
  assert.equal(sosDetailPath(42), "/sos/42")
  assert.equal(sosDetailId("/sos/42"), 42)
  assert.equal(sosDetailId("/sos/42/?x=1"), 42)
  assert.equal(sosDetailId("/sos"), null)
  assert.equal(sosDetailId("/sos/abc"), null)
  assert.equal(sosDetailId("/sos/0"), null)
  assert.equal(sosDetailId("/sos/-3"), null)
  assert.equal(sosDetailId("/sos/4/trail"), null)
  assert.equal(parseSosId("7"), 7)
  assert.equal(parseSosId("7.5"), null)
  assert.equal(parseSosId("1e3"), null)
  assert.equal(parseSosId(undefined), null)
})

// --- new-SOS detection and sound ---------------------------------------------

test("new SOS: only open ids not seen before; reviewing ones never ring", () => {
  const first = detectNewSos(new Set(), [sos(1), sos(2, { status: "reviewing" })])
  assert.deepEqual(first.newOpenIds, [1])
  assert.deepEqual([...first.seen].sort(), [1, 2])

  // The next poll with the same items: nothing new, so no second sound.
  const second = detectNewSos(first.seen, [sos(1), sos(2, { status: "reviewing" })])
  assert.deepEqual(second.newOpenIds, [])

  // A third SOS arrives.
  const third = detectNewSos(second.seen, [sos(3), sos(1), sos(2, { status: "reviewing" })])
  assert.deepEqual(third.newOpenIds, [3])

  // An SOS that drops out of the list (resolved) and is never re-announced.
  const fourth = detectNewSos(third.seen, [sos(3)])
  assert.deepEqual(fourth.newOpenIds, [])
  assert.ok(fourth.seen.has(1), "seen ids are kept so a flapping list doesn't ring twice")
})

test("detection does not mutate the previous set", () => {
  const prev = new Set<number>([1])
  detectNewSos(prev, [sos(2)])
  assert.deepEqual([...prev], [1])
})

test("sound decision: play, wait for a click, or stay quiet", () => {
  assert.equal(sosSoundDecision({ newOpenIds: [], muted: false, unlocked: true }), "none")
  assert.equal(sosSoundDecision({ newOpenIds: [1], muted: false, unlocked: true }), "play")
  assert.equal(sosSoundDecision({ newOpenIds: [1], muted: false, unlocked: false }), "wait-for-unlock")
  assert.equal(sosSoundDecision({ newOpenIds: [1], muted: true, unlocked: true }), "none")
  assert.equal(sosSoundDecision({ newOpenIds: [1], muted: true, unlocked: false }), "none")
})

test("repeat: the tone is due again at exactly 60 s, not at 59.9 s", () => {
  const base = { openCount: 1, muted: false, unlocked: true, lastPlayedAt: 1_000_000 }
  assert.equal(SOS_REPEAT_MS, 60_000)
  assert.equal(sosRepeatDue({ ...base, now: 1_000_000 + 59_900 }), false)
  assert.equal(sosRepeatDue({ ...base, now: 1_000_000 + 60_000 }), true)
  assert.equal(sosRepeatDue({ ...base, now: 1_000_000 + 125_000 }), true)
})

test("repeat: never when muted, nothing open, or audio locked", () => {
  const base = { openCount: 2, muted: false, unlocked: true, lastPlayedAt: 0, now: 600_000 }
  assert.equal(sosRepeatDue(base), true)
  assert.equal(sosRepeatDue({ ...base, muted: true }), false)
  assert.equal(sosRepeatDue({ ...base, openCount: 0 }), false)
  assert.equal(sosRepeatDue({ ...base, unlocked: false }), false)
})

test("repeat: no play yet means not due (unmuting waits, never bursts)", () => {
  assert.equal(sosRepeatDue({ openCount: 1, muted: false, unlocked: true, lastPlayedAt: null, now: 9_999_999 }), false)
})

test("repeat: a new-SOS play resets the clock, so there is no double beep", () => {
  const input = { openCount: 1, muted: false, unlocked: true }
  // Played at t=0; a new SOS rings at t=50 s and becomes the last play.
  assert.equal(sosRepeatDue({ ...input, lastPlayedAt: 0, now: 60_000 }), true)
  assert.equal(sosRepeatDue({ ...input, lastPlayedAt: 50_000, now: 60_000 }), false)
  assert.equal(sosRepeatDue({ ...input, lastPlayedAt: 50_000, now: 109_999 }), false)
  assert.equal(sosRepeatDue({ ...input, lastPlayedAt: 50_000, now: 110_000 }), true)
})

// --- banner -------------------------------------------------------------------

test("banner line: driver, plate and minutes on the server clock", () => {
  assert.equal(sosBannerLine(sos(1), SERVER), "SOS: Driver 1 · ABC 1 · 5 min ago")
  assert.equal(
    sosBannerLine(sos(1, { driver: { name: null }, plate: null, createdAt: "2026-12-17T02:05:10Z" }), SERVER),
    "SOS: Unknown driver · No plate · just now",
  )
})

test("minutes ago never goes negative and survives bad input", () => {
  assert.equal(minutesAgo("2026-12-17T02:00:00Z", SERVER), 5)
  assert.equal(minutesAgo("2026-12-17T02:06:00Z", SERVER), 0, "a client clock ahead is clamped")
  assert.equal(minutesAgo("nonsense", SERVER), 0)
})

test("banner state: open SOS persist; acknowledged and resolved leave the alert", () => {
  const none = sosBannerState([], SERVER)
  assert.equal(none.open.length, 0)
  assert.equal(none.headline, null)

  const one = sosBannerState([sos(1)], SERVER)
  assert.equal(one.headline, "SOS: Driver 1 · ABC 1 · 5 min ago")
  assert.equal(one.open.length, 1)

  const many = sosBannerState([sos(3), sos(2, { status: "reviewing" }), sos(1)], SERVER)
  assert.equal(many.headline, "2 open SOS alerts")
  assert.deepEqual(many.open.map((item) => item.id), [3, 1], "newest first, acknowledged ones left out")
  assert.equal(many.handlingCount, 1)

  const handled = sosBannerState([sos(2, { status: "reviewing" })], SERVER)
  assert.equal(handled.open.length, 0)
  assert.equal(handled.headline, null)
  assert.equal(handled.handlingCount, 1)

  // A resolved SOS (any stray in the list) never shows.
  assert.equal(sosBannerState([sos(4, { status: "resolved" })], SERVER).handlingCount, 0)
})

test("screen-reader announcement names each new SOS once", () => {
  assert.equal(sosAnnouncement([]), "")
  assert.equal(sosAnnouncement([sos(1)]), "New SOS from Driver 1, ABC 1.")
  assert.equal(
    sosAnnouncement([sos(1), sos(2, { driver: { name: null }, plate: null })]),
    "2 new SOS alerts: Driver 1, ABC 1; Unknown driver, No plate.",
  )
})

test("tab title flashes while an SOS is open and restores after", () => {
  assert.equal(sosTitle("MOVE Apayao", 0, 0), "MOVE Apayao")
  assert.equal(sosTitle("MOVE Apayao", 0, 1), "MOVE Apayao")
  assert.equal(sosTitle("MOVE Apayao", 2, 0), "(2) SOS! MOVE Apayao")
  assert.equal(sosTitle("MOVE Apayao", 2, 1), "MOVE Apayao")
  assert.equal(sosTitle("MOVE Apayao", 1, 2), "(1) SOS! MOVE Apayao")
})

// --- 409 and other error copy ------------------------------------------------------

test("409 SOS_ALREADY_ACKNOWLEDGED names the admin who got there first", () => {
  const copy = sosActionErrorCopy(
    { status: 409, data: { code: "SOS_ALREADY_ACKNOWLEDGED", error: "x", sos: { acknowledgedBy: { id: "a2", name: "Maria Admin" } } } },
    "acknowledge",
  )
  assert.equal(copy.title, "Already acknowledged")
  assert.match(copy.description, /Maria Admin acknowledged this SOS first/)

  // The incident PATCH carries `report`, whose acknowledgedBy is an id only.
  const patch = sosActionErrorCopy(
    { status: 409, data: { code: "SOS_ALREADY_ACKNOWLEDGED", report: { acknowledgedBy: "a2" } } },
    "resolve",
  )
  assert.match(patch.description, /Another admin acknowledged this SOS first/)
})

test("409 SOS_CLOSED says who closed it: the driver or the office", () => {
  const resolved = sosActionErrorCopy({ status: 409, data: { code: "SOS_CLOSED", sos: { cancelledByReporter: false } } }, "acknowledge")
  assert.equal(resolved.title, "SOS already closed")
  assert.match(resolved.description, /already resolved/)

  const cancelled = sosActionErrorCopy({ status: 409, data: { code: "SOS_CLOSED", report: { cancelledByReporter: true } } }, "resolve")
  assert.match(cancelled.description, /driver cancelled this SOS/)
})

test("other 409s, 404, 403 and network errors", () => {
  const other = sosActionErrorCopy({ status: 409, data: { error: "Something changed" } }, "acknowledge")
  assert.equal(other.description, "Something changed")
  assert.match(sosActionErrorCopy({ status: 409, data: null }, "resolve").description, /Refresh/)

  const missing = sosActionErrorCopy({ status: 404, data: { code: "SOS_NOT_FOUND" } }, "acknowledge")
  assert.equal(missing.title, "SOS not found")
  assert.match(missing.description, /outside your area/)

  assert.match(sosActionErrorCopy({ status: 403 }, "resolve").description, /provincial admins/)
  assert.equal(sosActionErrorCopy(new TypeError("Failed to fetch"), "acknowledge").title, "Could not acknowledge SOS")
  assert.equal(sosActionErrorCopy(new TypeError("Failed to fetch"), "resolve").description, "Failed to fetch")
  assert.equal(sosActionErrorCopy(null, "resolve").title, "Could not resolve SOS")
})

test("success copy, including the same admin's replay", () => {
  assert.equal(sosActionSuccessCopy("acknowledge", false).title, "SOS acknowledged")
  assert.equal(sosActionSuccessCopy("acknowledge", true).title, "Already acknowledged by you")
  assert.equal(sosActionSuccessCopy("resolve", false).title, "SOS resolved")
  assert.equal(sosActionSuccessCopy("resolve", true).title, "SOS resolved")
})

// --- position and trail formatting --------------------------------------------------

test("position formatting, with null for an SOS without a fix", () => {
  assert.equal(formatSosPosition(18.123456, 121.987654), "18.12346, 121.98765")
  assert.equal(formatSosPosition(null, null), LOCATION_UNKNOWN)
  assert.equal(formatSosPosition(18, null), LOCATION_UNKNOWN)
  assert.equal(formatSosPosition(undefined, 121), LOCATION_UNKNOWN)
  assert.equal(formatSosPosition(Number.NaN, 121), LOCATION_UNKNOWN)
  assert.equal(LOCATION_UNKNOWN, "Location unknown")
})

test("accuracy and age labels", () => {
  assert.equal(formatAccuracy(12.4), "±12 m")
  assert.equal(formatAccuracy(0), "±0 m")
  assert.equal(formatAccuracy(1500), "±1.5 km")
  assert.equal(formatAccuracy(null), null)
  assert.equal(formatAccuracy(-1), null)

  assert.equal(formatLocationAge(5), "just now")
  assert.equal(formatLocationAge(45), "45 s ago")
  assert.equal(formatLocationAge(180), "3 min ago")
  assert.equal(formatLocationAge(2 * 3600 + 5 * 60), "2 h 5 min ago")
  assert.equal(formatLocationAge(null), "age unknown")
  assert.equal(formatLocationAge(-4), "just now")
})

test("trail path keeps valid points in order", () => {
  const path = trailPath([
    { capturedAt: "a", lat: 18.1, lon: 121.1, accuracyM: 5 },
    { capturedAt: "b", lat: Number.NaN, lon: 121.2, accuracyM: null },
    { capturedAt: "c", lat: 18.3, lon: 121.3, accuracyM: null },
  ])
  assert.deepEqual(path, [
    { lat: 18.1, lng: 121.1 },
    { lat: 18.3, lng: 121.3 },
  ])
  assert.deepEqual(trailPath(undefined), [])
})

test("the latest position's accuracy comes from its trail point", () => {
  const points = [
    { capturedAt: "2026-12-17T02:00:00.000Z", lat: 18.1, lon: 121.1, accuracyM: 30 },
    { capturedAt: "2026-12-17T02:01:00.000Z", lat: 18.2, lon: 121.2, accuracyM: 8 },
  ]
  assert.equal(latestPointAccuracy({ capturedAt: "2026-12-17T02:01:00Z" }, points), 8, "same instant, other ISO spelling")
  assert.equal(latestPointAccuracy({ capturedAt: "2026-12-17T02:00:00Z" }, points), 30)
  assert.equal(latestPointAccuracy({ capturedAt: "2026-12-17T03:00:00Z" }, points), null, "a point not stored in the trail")
  assert.equal(latestPointAccuracy(null, points), null)
  assert.equal(latestPointAccuracy({ capturedAt: null }, points), null)
})

test("times are on the Manila clock", () => {
  // 17:30 UTC on the 16th is 01:30 on the 17th in Manila.
  assert.match(sosTime("2026-12-16T17:30:00Z"), /Dec 17, 2026.*1:30:00\s?am \(Manila\)/i)
  assert.equal(sosTime(null), "—")
})

// --- feed health, polling, map framing (fix round 1) ------------------------------

test("feed health: an errored or old feed never reads as 'no SOS'", () => {
  const checked = Date.parse("2026-12-16T17:30:00Z") // 1:30 am Manila
  assert.deepEqual(feedHealth(false, checked, checked + 5_000), { ok: true, message: null })
  assert.equal(feedHealth(false, checked, checked + 30_000).ok, true, "30 s is still fresh")

  const old = feedHealth(false, checked, checked + 30_001)
  assert.equal(old.ok, false, "older than 30 s without an error")
  assert.match(old.message!, /^SOS feed not updating, last checked 1:30\s?am \(Manila\)$/i)

  const errored = feedHealth(true, checked, checked + 1_000)
  assert.equal(errored.ok, false, "an error with fresh data still warns")
  assert.match(errored.message!, /last checked 1:30\s?am \(Manila\)/i)

  assert.deepEqual(feedHealth(false, 0, checked), { ok: true, message: null }, "first load still running")
  assert.equal(feedHealth(false, 0, checked + 30_000, checked).ok, true, "first load, 30 s after mount")
  assert.deepEqual(
    feedHealth(false, 0, checked + 30_001, checked),
    { ok: false, message: "SOS feed not updating, no successful check yet" },
    "a first load that hangs past 30 s warns",
  )
  // Offline: React Query pauses the fetch, so there is no error to see.
  assert.equal(feedHealth(false, checked, checked + 1_000, checked, true).ok, false, "paused with fresh data")
  assert.match(feedHealth(false, checked, checked + 1_000, checked, true).message!, /last checked 1:30\s?am/i)
  assert.equal(feedHealth(false, 0, checked, checked, true).ok, false, "paused before any success")
  assert.deepEqual(feedHealth(true, 0, checked), {
    ok: false,
    message: "SOS feed not updating, no successful check yet",
  })
})

test("poll is due 10 s after the last attempt, success or error, never mid-request", () => {
  const t = 1_000_000
  assert.equal(sosPollDue({ now: t + 9_999, dataUpdatedAt: t, errorUpdatedAt: 0, isFetching: false }), false)
  assert.equal(sosPollDue({ now: t + 10_000, dataUpdatedAt: t, errorUpdatedAt: 0, isFetching: false }), true)
  assert.equal(sosPollDue({ now: t + 10_000, dataUpdatedAt: t, errorUpdatedAt: 0, isFetching: true }), false)
  assert.equal(
    sosPollDue({ now: t + 12_000, dataUpdatedAt: t, errorUpdatedAt: t + 5_000, isFetching: false }),
    false,
    "a recent failed attempt counts",
  )
  assert.equal(sosPollDue({ now: t, dataUpdatedAt: 0, errorUpdatedAt: 0, isFetching: false }), true)
})

test("map framing: centred at street zoom when the points have no area", () => {
  assert.equal(sosMapView([]), null)
  assert.deepEqual(sosMapView([{ lat: 18.1, lng: 121.1 }]), {
    kind: "center",
    center: { lat: 18.1, lng: 121.1 },
    zoom: SOS_MAP_ZOOM,
  })
  // A trail point plus the identical latest point, or a stationary driver.
  const still = sosMapView([
    { lat: 18.1, lng: 121.1 },
    { lat: 18.10001, lng: 121.10002 },
    { lat: 18.1, lng: 121.1 },
  ])
  assert.equal(still?.kind, "center")
  assert.equal(SOS_MAP_ZOOM, 16)

  const moving = sosMapView([
    { lat: 18.1, lng: 121.1 },
    { lat: 18.12, lng: 121.13 },
  ])
  assert.deepEqual(moving, { kind: "fit", bounds: { north: 18.12, south: 18.1, east: 121.13, west: 121.1 } })
  assert.equal(sosMapView([{ lat: Number.NaN, lng: 1 }]), null)
})
