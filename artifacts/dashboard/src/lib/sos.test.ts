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

test("repeat: the tone is due again at exactly 20 s, not at 19.9 s", () => {
  const base = { openCount: 1, muted: false, unlocked: true, lastPlayedAt: 1_000_000 }
  assert.equal(SOS_REPEAT_MS, 20_000)
  assert.equal(sosRepeatDue({ ...base, now: 1_000_000 + 19_900 }), false)
  assert.equal(sosRepeatDue({ ...base, now: 1_000_000 + 20_000 }), true)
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
  // Played at t=0; a new SOS rings at t=15 s and becomes the last play.
  assert.equal(sosRepeatDue({ ...input, lastPlayedAt: 0, now: 20_000 }), true)
  assert.equal(sosRepeatDue({ ...input, lastPlayedAt: 15_000, now: 20_000 }), false)
  assert.equal(sosRepeatDue({ ...input, lastPlayedAt: 15_000, now: 34_999 }), false)
  assert.equal(sosRepeatDue({ ...input, lastPlayedAt: 15_000, now: 35_000 }), true)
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

test("banner state: an SOS stays until somebody takes it or it is closed", () => {
  const none = sosBannerState([], SERVER)
  assert.equal(none.open.length, 0)
  assert.equal(none.headline, null)

  const one = sosBannerState([sos(1)], SERVER)
  assert.equal(one.headline, "SOS: Driver 1 · ABC 1 · 5 min ago")
  assert.equal(one.open.length, 1)

  const many = sosBannerState([sos(3), sos(2, { status: "reviewing" }), sos(1)], SERVER)
  assert.equal(many.headline, "2 SOS are waiting")
  assert.deepEqual(many.open.map((item) => item.id), [3, 1], "newest first, those that somebody has taken left out")

  const handled = sosBannerState([sos(2, { status: "reviewing" })], SERVER)
  assert.equal(handled.open.length, 0)
  assert.equal(handled.headline, null)
  assert.ok(handled.handling)

  // A resolved SOS (any stray in the list) never shows.
  assert.equal(sosBannerState([sos(4, { status: "resolved" })], SERVER).handling, null)
})

test("the banner says who takes care of which SOS and leads to it", () => {
  const taken = (id: number, admin: string | null, driver: string | null) =>
    sos(id, { status: "reviewing", acknowledgedBy: { name: admin }, driver: { name: driver } })
  const handling = (...items: SosLike[]) => sosBannerState(items, SERVER).handling

  assert.deepEqual(handling(taken(7, "Rosa Tamayo", "Wilma Accad")), {
    text: "Rosa Tamayo takes care of the SOS from Wilma Accad.",
    path: "/sos/7",
  })
  assert.equal(handling(taken(7, null, null))!.text, "An admin takes care of the SOS from a driver.")
  assert.equal(handling(taken(7, "  ", " "))!.text, "An admin takes care of the SOS from a driver.")
  assert.equal(handling(sos(7, { status: "reviewing", acknowledgedBy: null }))!.text, "An admin takes care of the SOS from Driver 7.")
  assert.deepEqual(handling(taken(7, "Rosa Tamayo", "Wilma Accad"), taken(8, null, null)), {
    text: "2 SOS are being taken care of.",
    path: "/sos",
  })
  assert.equal(handling(), null)
})

test("the banner says in words where the driver is, once that is known", () => {
  const near = { name: "Tumog", municipality: "Luna", distanceM: 1_840, direction: "southwest" } as const
  const [item] = sosBannerState([sos(1, { latestLocation: { near } })], SERVER).open
  assert.equal(item!.place, "About 1.8 km southwest of Tumog, Luna")
  // No position yet, no known place near it, and a server that does not send it yet.
  for (const latestLocation of [null, { near: null }, {}, undefined]) {
    assert.equal(sosBannerState([sos(1, { latestLocation })], SERVER).open[0]!.place, null)
  }
})

test("screen-reader announcement names each new SOS once", () => {
  assert.equal(sosAnnouncement([]), "")
  assert.equal(sosAnnouncement([sos(1)]), "New SOS from Driver 1, ABC 1.")
  assert.equal(
    sosAnnouncement([sos(1), sos(2, { driver: { name: null }, plate: null })]),
    "2 new SOS: Driver 1, ABC 1; Unknown driver, No plate.",
  )
})

test("somebody who hears the page is told the place too", () => {
  const near = { name: "Tumog", municipality: "Luna", distanceM: 100, direction: "north" } as const
  assert.equal(sosAnnouncement([sos(1, { latestLocation: { near } })]), "New SOS from Driver 1, ABC 1. Near Tumog, Luna.")
})

test("tab title flashes while an SOS is open and restores after", () => {
  assert.equal(sosTitle("MOVE Apayao", 0, 0), "MOVE Apayao")
  assert.equal(sosTitle("MOVE Apayao", 0, 1), "MOVE Apayao")
  assert.equal(sosTitle("MOVE Apayao", 2, 0), "(2) SOS! MOVE Apayao")
  assert.equal(sosTitle("MOVE Apayao", 2, 1), "MOVE Apayao")
  assert.equal(sosTitle("MOVE Apayao", 1, 2), "(1) SOS! MOVE Apayao")
})

// --- 409 and other error copy ------------------------------------------------------

test("a second admin reads who has taken the SOS", () => {
  const taken = (sos: unknown) => sosActionErrorCopy({ status: 409, data: { code: "SOS_ALREADY_ACKNOWLEDGED", error: "x", sos } }, "acknowledge")
  assert.deepEqual(taken({ acknowledgedBy: { id: "a2", name: "Rosa Tamayo" } }), {
    title: "Already taken",
    description: "Rosa Tamayo has already taken this SOS.",
  })
  for (const nameless of [{ acknowledgedBy: { id: "a2", name: null } }, { acknowledgedBy: "a2" }, undefined]) {
    assert.equal(taken(nameless).description, "Another admin has already taken this SOS.")
  }
})

test("who comes too late reads who closed the SOS: an admin or the driver", () => {
  const closed = (data: object, action: "acknowledge" | "resolve" = "resolve") =>
    sosActionErrorCopy({ status: 409, data: { code: "SOS_CLOSED", error: "x", ...data } }, action)
  assert.deepEqual(closed({ sos: { cancelledByReporter: false, resolvedBy: { id: "a2", name: "Rosa Tamayo" } } }, "acknowledge"), {
    title: "Already closed",
    description: "Rosa Tamayo has already closed this SOS.",
  })
  // The answer to closing names nobody, only an id.
  assert.equal(closed({ report: { cancelledByReporter: false, resolvedBy: "a2" } }).description, "This SOS is already closed.")
  assert.equal(
    closed({ report: { cancelledByReporter: true, resolvedBy: "driver-1" } }).description,
    "The driver ended it: \"I'm safe\".",
  )
  // The driver's name is not that of an admin who closed it.
  assert.equal(
    closed({ sos: { cancelledByReporter: true, resolvedBy: { id: "driver-1", name: "Wilma Accad" } } }, "acknowledge").description,
    "The driver ended it: \"I'm safe\".",
  )
})

test("a failed press says what failed and what to do, without words from the machine", () => {
  const offline = sosActionErrorCopy(new TypeError("Failed to fetch"), "acknowledge")
  assert.equal(offline.title, "Could not take the SOS")
  assert.equal(offline.description, "The server did not answer. Check your connection and try again.")
  assert.equal(sosActionErrorCopy(null, "resolve").title, "Could not close the SOS")

  const broken = sosActionErrorCopy({ status: 500, data: { error: "relation does not exist" }, message: "HTTP 500" }, "resolve")
  assert.equal(broken.title, "Could not close the SOS")
  assert.equal(broken.description, "The server has a problem. Try again in a moment.")

  assert.equal(
    sosActionErrorCopy({ status: 409, data: { error: "Something changed" } }, "acknowledge").description,
    "This SOS has just changed. Look at it again, then try once more.",
  )
  assert.deepEqual(sosActionErrorCopy({ status: 404, data: { code: "SOS_NOT_FOUND" } }, "acknowledge"), {
    title: "SOS not found",
    description: "This SOS does not exist any more, or it is not in your town.",
  })
  assert.equal(sosActionErrorCopy({ status: 403 }, "resolve").description, "Only the provincial office can close an SOS.")
  assert.equal(sosActionErrorCopy({ status: 403 }, "acknowledge").description, "Your account can't take an SOS.")
})

test("a press that worked says what happens on the driver's phone", () => {
  assert.deepEqual(sosActionSuccessCopy("acknowledge", false), {
    title: "You take care of this SOS",
    description: "The driver's phone shows that the office is responding. Call the driver now.",
  })
  // Pressed twice, or sent again after the connection broke.
  assert.equal(sosActionSuccessCopy("acknowledge", true).title, "You have already taken this SOS")
  assert.deepEqual(sosActionSuccessCopy("resolve", false), {
    title: "The SOS is closed",
    description: "The driver's phone goes back to its normal screen.",
  })
  assert.deepEqual(sosActionSuccessCopy("resolve", true), sosActionSuccessCopy("resolve", false))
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

// --- feed health, polling, map framing (fix round 1) ------------------------------

test("feed health: an errored or old feed never reads as 'no SOS'", () => {
  const checked = Date.parse("2026-12-16T17:30:00Z") // 1:30 am Manila
  assert.deepEqual(feedHealth(false, checked, checked + 5_000), { ok: true, message: null })
  assert.equal(feedHealth(false, checked, checked + 30_000).ok, true, "30 s is still fresh")

  const old = feedHealth(false, checked, checked + 30_001)
  assert.equal(old.ok, false, "older than 30 s without an error")
  assert.equal(old.message, "The SOS list is from 1:30 AM")
  // A computer that was asleep: the day belongs to it.
  assert.equal(feedHealth(false, checked, checked + 86_400_000).message, "The SOS list is from 17 Dec 2026, 1:30 AM")

  const errored = feedHealth(true, checked, checked + 1_000)
  assert.equal(errored.ok, false, "an error with fresh data still warns")
  assert.equal(errored.message, "The SOS list is from 1:30 AM")

  assert.deepEqual(feedHealth(false, 0, checked), { ok: true, message: null }, "first load still running")
  assert.equal(feedHealth(false, 0, checked + 30_000, checked).ok, true, "first load, 30 s after mount")
  assert.deepEqual(
    feedHealth(false, 0, checked + 30_001, checked),
    { ok: false, message: "The SOS list could not be loaded" },
    "a first load that hangs past 30 s warns",
  )
  // Offline: React Query pauses the fetch, so there is no error to see.
  assert.equal(feedHealth(false, checked, checked + 1_000, checked, true).ok, false, "paused with fresh data")
  assert.equal(feedHealth(false, checked, checked + 1_000, checked, true).message, "The SOS list is from 1:30 AM")
  assert.equal(feedHealth(false, 0, checked, checked, true).ok, false, "paused before any success")
  assert.deepEqual(feedHealth(true, 0, checked), {
    ok: false,
    message: "The SOS list could not be loaded",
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
