import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { auditGroup, auditPeople, auditWords, type AuditLog } from "./audit-words"

const UUID = "3f0d8a52-7c11-4b7e-9c2f-5a1d2e3f4a5b"

const log = (action: string, metadata: unknown = null, over: Partial<AuditLog> = {}): AuditLog => ({
  id: 1,
  action,
  amount: null,
  metadata: metadata as AuditLog["metadata"],
  createdAt: "2026-12-28T10:05:09.000Z",
  actorId: "a1",
  actorEmail: "rosa@example.ph",
  targetUserId: null,
  targetEmail: null,
  targetName: null,
  ...over,
})
const detail = (action: string, metadata: unknown) => auditWords(log(action, metadata)).detail

/** Every action with the metadata the server writes for it, and what the office reads. */
const EXAMPLES: [action: string, metadata: Record<string, unknown> | null, title: string, detail: string | null][] = [
  // SOS, reports and feedback
  ["sos.raised", { incidentId: 7, tripId: 410, fixedLoopRunId: null, location: "sent", app: "ctrike" }, "SOS sent", "SOS #7, trip #410, with the place of the phone"],
  ["sos.push_throttled", { incidentId: 9, createdInWindow: 4, windowMinutes: 10 }, "SOS without a message to the office", "SOS #9: number 4 from this driver in 10 minutes"],
  ["sos.emailed", { incidentId: 7, sent: 3, failed: 1 }, "Email about an SOS", "SOS #7: 3 sent, 1 could not be sent"],
  ["sos.location", { incidentId: 7, stored: true, trail: "append" }, "Place sent during an SOS", "SOS #7"],
  ["sos.cancelled", { incidentId: 7, note: "The battery fell" }, "SOS ended by the driver", 'SOS #7. The driver wrote: "The battery fell"'],
  ["sos.acknowledged", { incidentId: 7, previousStatus: "open", scope: "municipality:Luna", via: "sos" }, "SOS taken", "SOS #7"],
  ["sos.resolved", { incidentId: 7, previousStatus: "reviewing", scope: "province", via: "incident_patch", closingResult: "help_came", hasNote: true }, "SOS closed", "SOS #7. Help came. A note was written"],
  ["incident.reported", { incidentId: 12, severity: "high", type: "flood", tripId: 410 }, "Report sent", "Flood #12, severity high, trip #410"],
  ["incident.status_changed", { incidentId: 12, previousStatus: "open", newStatus: "resolved" }, "Report changed", "Report #12: Open → Resolved"],
  ["feedback.created", { feedbackId: 9, category: "bug" }, "Feedback sent", "App bug"],
  ["feedback.status_changed", { feedbackId: 9, previousStatus: "open", newStatus: "resolved" }, "Feedback changed", "Open → Resolved"],

  // drivers
  ["driver.application.approved", { previousStatus: "pending", newStatus: "approved", reason: null, scope: "province" }, "Driver approved", "Pending review → Approved"],
  ["driver.application.rejected", { previousStatus: "pending", newStatus: "rejected", reason: "The licence has expired", scope: "province" }, "Application rejected", "Pending review → Rejected. Reason: The licence has expired"],
  ["driver.access.revoked", { previousStatus: "approved", newStatus: "revoked", reason: "Moved to another province", scope: "province" }, "Driver access revoked", "Approved → Access revoked. Reason: Moved to another province"],
  ["driver.municipality_changed", { driverId: UUID, from: null, to: "Luna" }, "Driver's town changed", "No town → Luna"],
  ["driver.service_class_changed", { driverId: UUID, from: "ctrike", to: "etrike", leftQueue: true, endedShift: true }, "Driver's service changed", "C-trike → E-trike. Taken out of the queue. Taken offline"],
  ["loop.driver_assigned", { targetType: "loop_route", targetId: "3" }, "Driver assigned to a loop", null],
  ["loop.driver_unassigned", { targetType: "loop_route", targetId: "3" }, "Driver removed from a loop", null],
  ["etrike.driver_assigned", { routeId: 3, vehicleId: 5 }, "Driver assigned to an e-trike route", null],
  ["etrike.driver_unassigned", { routeId: 3, vehicleId: 5 }, "Driver removed from an e-trike route", null],
  ["fixed_loop.driver_changed", { vehicleId: 3, driverId: UUID, previousDriverId: UUID }, "New driver of the e-jeep", null],
  ["iot.vehicle.assigned", { assignmentId: UUID, vehicleId: UUID }, "Vehicle assigned to a driver", null],
  ["wellness.consented", { consentVersion: "2026-12-17" }, "Driver agreed to wellness monitoring", null],
  ["wellness.withdrawn", { deletedSummaries: 12 }, "Driver ended wellness monitoring", "12 summaries deleted"],
  ["wellness.watch_linked", { pairingId: UUID }, "Driver linked a watch", null],
  ["wellness.device_issued", { pairingId: UUID, deviceId: UUID }, "Watch connected", null],

  // rides
  ["trip.cancelled", { tripId: 410, from: "accepted", reason: "admin_passenger_request", details: "She called the office" }, "Trip cancelled by the office", "Trip #410: Accepted → Cancelled. Reason: passenger request. She called the office"],
  ["trip.force_closed", { tripId: 410, from: "in_progress", outcome: "completed", reason: "The driver's phone broke" }, "Trip closed by the office", "Trip #410: In progress → Completed. Reason: The driver's phone broke"],
  ["trip.no_show_refused_mock_location", { tripId: 410 }, "No-show not accepted", "Trip #410: the driver's phone gave a made-up place"],
  ["trip.share_created", { tripId: 410, linkId: 5, revokedLinkIds: [4], expiresAt: "2026-12-28T16:05:00.000Z" }, "Trip link made", "Trip #410, until 29 Dec 2026, 12:05 AM"],
  ["trip.share_revoked", { tripId: 410, linkId: 5 }, "Trip link switched off", "Trip #410"],
  ["walk_up.force_closed", { walkUpId: 5, outcome: "completed", reason: "The phone broke", fare: 40 }, "Walk-up trip closed by the office", "Walk-up trip #5: Completed, fare ₱40.00. Reason: The phone broke"],
  ["fixed_loop.reserved", { reservationId: 31, runId: 12, seated: 2, standing: 1 }, "E-jeep ride booked", "E-jeep trip #12: 2 seated, 1 standing"],
  ["fixed_loop.walk_in", { reservationId: 32, runId: 12, seated: 1, standing: 0 }, "Passenger without a booking added", "E-jeep trip #12: 1 seated"],
  ["fixed_loop.cancelled", { reservationId: 31, runId: 12, reason: "changed_mind" }, "E-jeep booking cancelled", "E-jeep trip #12. Reason: changed their mind"],
  ["fixed_loop.boarded", { reservationId: 31, runId: 12 }, "Passenger got on the e-jeep", "E-jeep trip #12"],
  ["fixed_loop.no_show", { reservationId: 31, runId: 12 }, "Passenger did not come to the e-jeep", "E-jeep trip #12"],
  ["fixed_loop.boarding", { runId: 12 }, "E-jeep boarding started", "E-jeep trip #12"],
  ["fixed_loop.start", { runId: 12 }, "E-jeep trip started", "E-jeep trip #12"],
  ["fixed_loop.stop_confirmed", { runId: 12, stopIndex: 2 }, "E-jeep arrived at a stop", "E-jeep trip #12, stop 3"],
  ["fixed_loop.completed", { runId: 12, stopIndex: 7, fromStopIndex: 6 }, "E-jeep trip ended", "E-jeep trip #12"],
  ["fixed_loop.run_cancelled", { runId: 12 }, "E-jeep trip cancelled", "E-jeep trip #12"],
  ["fixed_loop.runs_cancelled", { runIds: [12], date: "2026-12-31", reason: "broken", people: 6 }, "E-jeep trips cancelled by the office", "E-jeep trip #12 of 31 Dec 2026. Reason: broken. 6 people had booked"],
  ["fixed_loop.runs_restored", { runIds: [12, 13], date: "2026-12-31", people: 6, keptPlaces: 4 }, "E-jeep trips brought back", "2 e-jeep trips of 31 Dec 2026: #12, #13. 4 people got their places back. 2 people must book again"],
  ["fixed_loop.run_ended", { runId: 12, how: "cannot_go_on", reason: "road_closed", people: 3 }, "E-jeep trip ended", "E-jeep trip #12: Could not go on. Reason: road closed. 3 people lost the ride"],
  ["fixed_loop.switched_off", { reason: "no_driver", runIds: [12, 13, 14], people: 9 }, "E-jeep switched off", "Reason: no driver. 3 trips cancelled. 9 people had booked"],
  ["fixed_loop.switched_on", { runIds: [12, 13, 14], people: 9, keptPlaces: 0 }, "E-jeep switched on", "3 trips brought back. 9 people must book again"],
  ["receipt.generated", { kind: "trip", id: 410, number: "MA-T-000410" }, "Receipt made", "Receipt MA-T-000410"],
  ["receipt.emailed", { kind: "reservation", id: 31, number: "MA-E-000031" }, "Receipt sent by email", "Receipt MA-E-000031"],

  // accounts
  ["user.consent_updated", { termsVersion: "2026-12-24", privacyVersion: "2026-12-30", ageConfirmed: true }, "Terms and privacy notice accepted", "Terms of 24 Dec 2026, privacy notice of 30 Dec 2026"],
  ["user.admin_created", { role: "municipal_admin", municipality: "Luna" }, "Office account created", "Municipal admin, Luna"],
  ["user.access_changed", { active: false, role: "admin", municipality: null }, "Office account changed", "Switched off: Admin"],
  ["user.access_changed", { active: false, role: "admin", municipality: null, sosOpenAgain: [31] }, "Office account changed", "Switched off: Admin. SOS #31 open again"],
  ["user.password_changed", { via: "link" }, "New password for an office account", "With the link of an email"],
  ["user.password_changed", { via: "signed_in" }, "New password for an office account", "While signed in"],
  ["user.wellness_access_changed", { canViewWellness: true, previous: false }, "Access to driver wellness changed", "Off → On"],
  ["account_deletion.requested", { requestId: UUID }, "Account deletion requested", null],
  ["account_deletion.reviewing", { requestId: UUID }, "Account deletion under review", null],
  ["account_deletion.completed", { requestId: UUID, operationalRecordsRetained: true }, "Account deleted", "Some records are kept"],
  ["subscription.created", { subscriptionId: 3, plan: "premium_monthly", startsAt: "2026-11-30T17:00:00.000Z", expiresAt: "2026-12-31T15:00:00.000Z" }, "Subscription created", "Premium monthly, 1 Dec 2026 to 31 Dec 2026"],
  ["subscription.status_changed", { subscriptionId: 3, previousStatus: "active", newStatus: "cancelled" }, "Subscription changed", "Active → Cancelled"],

  // stops, places and settings
  ["office_phone.updated", { area: "Luna", before: "09171234567", after: "09187654321", scope: "province" }, "Office phone changed", "Office phone of Luna: 0917 123 4567 → 0918 765 4321"],
  ["emergency_phone.updated", { area: "province", kind: "rescue", before: null, after: "078123456", scope: "province" }, "Emergency phone changed", "Rescue team of the province: no number → 078 123 456"],
  ["place.created", { placeId: 12, after: { name: "Tumog", otherNames: [], kind: "barangay", municipality: "Luna", lat: 18.3, lon: 121.4, shown: true }, scope: "province" }, "Place added", "Tumog: Barangay in Luna"],
  ["place.updated", { placeId: 12, before: { name: "Tumog", shown: true }, after: { name: "Tumog Chapel", shown: false }, scope: "province" }, "Place changed", "Name: Tumog → Tumog Chapel; Shown in the app: Yes → No"],
  ["terminal.created", { terminalId: 2, after: { name: "Luna market", lat: 18.3, lon: 121.4, radiusM: 60, status: "open", notes: null } }, "C-trike terminal added", "Luna market"],
  ["terminal.updated", { terminalId: 2, before: { status: "open" }, after: { status: "closed" }, queueEntriesClosed: 3 }, "C-trike terminal changed", "Status: Open → Closed. 3 drivers taken out of the queue"],
  ["charging_station.created", { stationId: 4, after: { name: "Capitol", lat: 18, lon: 121, serves: ["ejeep"], isActive: true } }, "Charging station added", "Capitol"],
  ["charging_station.updated", { stationId: 4, before: { serves: ["ejeep"], spots: null }, after: { serves: ["ejeep", "etrike"], spots: 4 } }, "Charging station changed", "Serves: E-jeep → E-jeep, E-trike; Spots: empty → 4"],
  ["etrike.route_created", { routeId: 3, name: "Luna loop", stops: 5 }, "E-trike route created", "Luna loop, 5 stops"],
  ["etrike.route_updated", { routeId: 3, name: "Luna loop", changed: ["name", "municipality", "isActive"] }, "E-trike route changed", "Luna loop. Changed: name, town, on or off"],
  ["etrike.stops_replaced", { routeId: 3, name: "Luna loop", version: 4, kept: [1, 2, 3], added: [9], retired: [4, 5] }, "E-trike stops changed", "Luna loop. 1 added, 2 removed, 3 kept"],
  [
    "fixed_loop.stops_updated",
    {
      serviceId: "pudtol-asc", previousVersion: "a", version: "b", departuresUpdated: 6, departuresKept: 1,
      before: { outboundStops: [{ key: "a", name: "Pudtol", lat: 18.2, lon: 121.3 }, { key: "z", name: "ASC" }], returnStops: [{ key: "z", name: "ASC" }, { key: "a", name: "Pudtol", lat: 18.2, lon: 121.3 }] },
      after: { outboundStops: [{ key: "a", name: "Pudtol", lat: 18.2, lon: 121.3 }, { key: "m", name: "Luna market" }, { key: "z", name: "ASC Luna" }], returnStops: [{ key: "z", name: "ASC Luna" }, { key: "a", name: "Pudtol", lat: 18.2, lon: 121.3 }] },
    },
    "E-jeep stops changed",
    'Pudtol → ASC: added Luna market; Renamed "ASC" to "ASC Luna"',
  ],
  ["fixed_loop.road_line_built", { serviceId: "pudtol-asc", source: "saved_loop", routeId: 2, lengthM: { outbound: 14210, return: 13900 } }, "E-jeep road line made", "Pudtol → ASC 14.2 km, ASC → Pudtol 13.9 km"],
  ["fixed_loop.road_line_confirmed", { serviceId: "pudtol-asc", direction: "return", lengthM: 13900 }, "E-jeep road line confirmed", "ASC → Pudtol 13.9 km"],
  ["loop.created", { targetType: "loop_route", targetId: "3", name: "Luna loop", stopCount: 5, distanceKm: 12.34, distanceSource: "osrm" }, "Loop created", "Luna loop, 5 stops, 12.3 km"],
  ["fare.policy.updated", { farePolicyId: 1, name: "Default", baseFare: 40, perKmFare: 10, minimumFare: 40, extraPassengerFare: 12.5 }, "C-trike fares changed", "Base fare ₱40.00, per kilometre ₱10.00, minimum fare ₱40.00, extra passenger fee ₱12.50"],
  ["environment_factors.created", { factorSetId: 2, effectiveFrom: "2026-12-01", correction: true, correctionRequested: true }, "Environmental factors saved", "Used from 1 Dec 2026. A correction"],
  ["settings.wellness_toggled", { key: "wellness_enabled", enabled: true, previous: false }, "Driver wellness switched on or off", "Off → On"],
  ["iot.vehicle.created", { vehicleId: UUID, plateNumber: "ABC 123" }, "Vehicle added", "ABC 123"],
  ["iot.device.provisioned", { deviceId: UUID, externalId: `move-${UUID}`, vehicleId: UUID }, "Tracker added", null],
  ["iot.device.revoked", { deviceId: UUID, externalId: "861234567890123" }, "Tracker switched off", "Tracker 861234567890123"],
  ["tracker.registered", { deviceId: UUID, imei: "861234567890123", vehicleId: UUID }, "Tracker added", "Tracker 861234567890123"],
  ["tracker_alert.acknowledged", { alertId: 4, deviceId: UUID, kind: "power_cut" }, "Tracker alert acknowledged", "Power cut"],

  // looked at and downloaded
  ["trip_chat.viewed", { tripId: 410 }, "Trip chat read", "Trip #410"],
  ["trip_chat.photo_viewed", { tripId: 410, messageId: 42 }, "Photo in a trip chat opened", "Trip #410"],
  ["municipal_admin.viewed_driver", { municipality: "Luna" }, "Municipal admin looked at a driver", "Luna"],
  ["municipal_admin.viewed_drivers", { municipality: "Luna", list: "live" }, "Municipal admin looked at a list", "Map of the drivers, Luna"],
  ["admin.viewed_driver_earnings", { municipality: "Luna", view: "work_summary", from: "2026-12-01", to: "2026-12-28" }, "Looked at a driver's work", "Work summary, 1 Dec 2026 to 28 Dec 2026"],
  ["admin.driver_trips_exported", { from: "2026-12-28", to: "2026-12-28", format: "xlsx", scope: "province" }, "Downloaded a driver's trips", "28 Dec 2026, Excel"],
  ["driver.trips_exported", { from: "2026-12-01", to: "2026-12-28", format: "pdf" }, "Driver downloaded own trips", "1 Dec 2026 to 28 Dec 2026, PDF"],
  ["report.downloaded", { report: "safety", from: "2026-12-01", to: "2026-12-28", format: "pdf", municipality: "Luna" }, "File downloaded", "Incidents, feedback and tracker alerts, 1 Dec 2026 to 28 Dec 2026, PDF, Luna"],
  ["wellness.viewed_list", { driverIds: [UUID], count: 1 }, "Looked at driver wellness", "1 driver"],
  ["wellness.viewed_driver", { hours: 24 }, "Looked at a driver's wellness", "The last 24 hours"],
]

test("each line says in words what was done and what was changed", () => {
  for (const [action, metadata, title, words] of EXAMPLES) {
    assert.deepEqual(auditWords(log(action, metadata)), { title, detail: words }, action)
  }
})

/** The names of the actions in the server's source. */
function writtenByTheServer(): string[] {
  const server = fileURLToPath(new URL("../../../api-server/src/", import.meta.url))
  const names = new Set<string>()
  for (const file of readdirSync(server, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".ts") || /(\.test|-test-kit)\.ts$/.test(file)) continue
    const source = readFileSync(join(server, file), "utf8")
    if (!/auditLogsTable|audit_logs|ReceiptAudit/.test(source)) continue
    for (const [, name] of source.matchAll(/["'`]([a-z_]{3,}(?:\.[a-z_${}]+)+)["'`]/g)) names.add(name!)
  }
  return [...names]
}

test("every action the server writes has words of its own", () => {
  const actions = writtenByTheServer().flatMap((name) =>
    // The one name that is put together while the server runs.
    name === "fixed_loop.${action}" ? ["fixed_loop.boarding", "fixed_loop.start"] : [name],
  )
  assert.ok(actions.length > 70, `only ${actions.length} actions found`)
  assert.deepEqual(actions.filter((action) => auditGroup(action) === null).sort(), [])
  const shown = new Set(EXAMPLES.map(([action]) => action))
  assert.deepEqual(actions.filter((action) => !shown.has(action)).sort(), [], "each one has an example above")
})

test("a line stays readable when its facts are gone or odd", () => {
  const odd = [undefined, null, {}, [], true, -1.5, Number.NaN, "", "  ", "some_code", { a: null }, [null, 3]]
  for (const [action, metadata, title] of EXAMPLES) {
    // The facts of a line go away with the account it is about.
    for (const none of [null, {}, [], "text", 3]) {
      const words = auditWords(log(action, none))
      assert.equal(words.title, title)
      assert.equal(words.detail, null, `${action} tells ${words.detail} without knowing anything`)
    }
    for (const value of odd) {
      const changed = Object.fromEntries(Object.keys(metadata ?? {}).map((key) => [key, value]))
      const { detail: words } = auditWords(log(action, changed))
      assert.doesNotMatch(words ?? "", /undefined|null|NaN|\[object|[{}]|Invalid/, `${action} with ${JSON.stringify(value)}`)
      assert.ok(words === null || words.trim() !== "", action)
    }
  }
})

test("no line shows a bare id", () => {
  for (const [action, metadata] of EXAMPLES) {
    const { detail: words } = auditWords(log(action, metadata))
    assert.doesNotMatch(words ?? "", /[0-9a-f]{8}-[0-9a-f]{4}|^#?\d+$/, action)
  }
})

test("what is known of an SOS is told exactly", () => {
  const raised = { incidentId: 7, tripId: null, fixedLoopRunId: null, app: "lgu" }
  assert.equal(detail("sos.raised", { ...raised, fixedLoopRunId: 12, location: "profile" }), "SOS #7, e-jeep trip #12, with the last known place")
  assert.equal(detail("sos.raised", { ...raised, location: "none" }), "SOS #7, without a place")
  assert.equal(detail("sos.emailed", { incidentId: 7, sent: 2, failed: 0 }), "SOS #7: 2 sent")
  assert.equal(detail("sos.emailed", { incidentId: 7, sent: 0, failed: 2 }), "SOS #7: 0 sent, 2 could not be sent")
  assert.equal(detail("sos.cancelled", { incidentId: 7, note: null }), "SOS #7")
  // Closed by a page that did not ask how it ended, and because the driver's account was deleted.
  assert.equal(detail("sos.resolved", { incidentId: 7, closingResult: null, hasNote: false }), "SOS #7")
  assert.equal(detail("sos.resolved", { incidentId: 8, reason: "account_deleted" }), "SOS #8. The driver's account was deleted")
})

test("e-jeep trips that the office cancelled: which ones, why, and how many people had booked", () => {
  const cancelled = (change: object) => detail("fixed_loop.runs_cancelled", { runIds: [12], date: "2026-12-31", reason: "broken", people: 6, ...change })
  assert.equal(cancelled({ people: 1 }), "E-jeep trip #12 of 31 Dec 2026. Reason: broken. 1 person had booked")
  assert.equal(cancelled({ people: 0 }), "E-jeep trip #12 of 31 Dec 2026. Reason: broken. Nobody had booked")
  // Trips of two days.
  assert.equal(cancelled({ runIds: [27, 28], date: null }), "2 e-jeep trips: #27, #28. Reason: broken. 6 people had booked")
  // A whole day: who looks for one of them finds this line by its number, and nothing is cut off.
  const day = Array.from({ length: 16 }, (_, i) => 90_212 + i)
  const words = cancelled({ runIds: day, date: "2027-01-01", reason: "holiday", people: 23 })!
  assert.match(words, /^16 e-jeep trips of 1 Jan 2027: #90212, .*, #90227\. Reason: holiday\. 23 people had booked$/)
  for (const id of day) assert.match(words, new RegExp(`#${id}\\b`))
  assert.deepEqual(
    ["broken", "weather", "road_closed", "no_driver", "holiday", "other"].map((reason) => cancelled({ reason })!.split(". ")[1]),
    ["Reason: broken", "Reason: weather", "Reason: road closed", "Reason: no driver", "Reason: holiday", "Reason: other"],
  )
})

test("an e-jeep trip that ended: it arrived, or it could not go on and who still waited lost the ride", () => {
  const ended = (change: object) => detail("fixed_loop.run_ended", { runId: 12, how: "cannot_go_on", reason: "broken", people: 1, ...change })
  assert.equal(ended({}), "E-jeep trip #12: Could not go on. Reason: broken. 1 person lost the ride")
  // In the driver's app nobody is asked why.
  assert.equal(ended({ reason: null, people: 0 }), "E-jeep trip #12: Could not go on")
  assert.equal(ended({ how: "arrived", reason: null, people: 0 }), "E-jeep trip #12: Arrived")
})

test("e-jeep trips that run again: who has the old place, and who must book again", () => {
  const back = (people: number, keptPlaces: number) => detail("fixed_loop.runs_restored", { runIds: [12], date: "2026-12-31", people, keptPlaces })
  assert.equal(back(4, 4), "E-jeep trip #12 of 31 Dec 2026. 4 people got their places back")
  assert.equal(back(2, 1), "E-jeep trip #12 of 31 Dec 2026. 1 person got the place back. 1 person must book again")
  assert.equal(back(0, 0), "E-jeep trip #12 of 31 Dec 2026")
  assert.equal(detail("fixed_loop.switched_on", { runIds: [12], people: 3 }), "1 trip brought back", "how many places came back is not known")
  assert.equal(detail("fixed_loop.switched_off", { reason: "holiday", runIds: [12], people: 0 }), "Reason: holiday. 1 trip cancelled. Nobody had booked")
  assert.equal(detail("fixed_loop.switched_off", { reason: "broken", runIds: [], people: 0 }), "Reason: broken. Nobody had booked")
  assert.equal(detail("fixed_loop.switched_on", { runIds: [], people: 0, keptPlaces: 0 }), null, "there is nothing to tell")
})

test("who looks through the rides finds what happened to the e-jeep trips, also when the e-jeep was switched off", () => {
  const names = ["runs_cancelled", "runs_restored", "run_ended", "switched_off", "switched_on"]
  assert.deepEqual(names.filter((name) => auditGroup(`fixed_loop.${name}`) !== "rides"), [])
  assert.equal(auditGroup("fixed_loop.driver_changed"), "drivers")
})

test("a number that is taken away or saved for the first time is told in words", () => {
  assert.equal(detail("office_phone.updated", { area: "province", before: "0781234567", after: null }), "Office phone of the province: 078 123 4567 → no number")
  assert.equal(detail("emergency_phone.updated", { area: "Luna", kind: "police", before: null, after: "09171234567" }), "Police of Luna: no number → 0917 123 4567")
})

test("a place that moved says so, and a line names the thing when the server wrote its name", () => {
  assert.equal(detail("place.updated", { placeId: 12, before: { lat: 18.1, lon: 121.1 }, after: { lat: 18.2, lon: 121.1 } }), "Moved on the map")
  assert.equal(detail("place.updated", { placeId: 12, name: "Tumog", before: { kind: "store", otherNames: [] }, after: { kind: "market", otherNames: ["Tumug", "Tomog"] } }), "Tumog. Other names: empty → Tumug, Tomog; Kind: Store → Market")
  assert.equal(detail("terminal.updated", { terminalId: 2, before: { radiusM: 60, notes: "By the church" }, after: { radiusM: 80, notes: null } }), "Radius: 60 m → 80 m; Notes: By the church → empty")
})

test("an account that is switched off names every SOS that is open again", () => {
  const off = { active: false, role: "municipal_admin", municipality: "Luna" }
  assert.equal(detail("user.access_changed", { ...off, sosOpenAgain: [31, 32] }), "Switched off: Municipal admin, Luna. SOS #31, SOS #32 open again")
  assert.equal(detail("user.access_changed", { ...off, sosOpenAgain: [] }), "Switched off: Municipal admin, Luna")
})

test("an older line about an e-trike route, without its name, reads as before", () => {
  assert.equal(detail("etrike.route_updated", { routeId: 3, changed: ["fare"] }), "Changed: fare")
  assert.equal(detail("etrike.stops_replaced", { routeId: 3, version: 4, kept: [1], added: [9], retired: [] }), "1 added, 0 removed, 1 kept")
})

test("a new service that ends the driver's e-trike route says so", () => {
  assert.equal(detail("driver.service_class_changed", { from: "etrike", to: "ejeep", unassignedRouteId: 3 }), "E-trike → E-jeep. Removed from the e-trike route")
})

test("a change that the short words can't show is still told as a change", () => {
  const long = "Beside the church, ".repeat(20)
  assert.equal(detail("terminal.updated", { terminalId: 2, before: { notes: `${long}left` }, after: { notes: `${long}right` } }), "Notes changed")
})

test("a sentence never ends with two dots", () => {
  assert.equal(
    detail("trip.cancelled", { tripId: 410, from: "matched", reason: "admin_other", details: "She called. The road is closed." }),
    "Trip #410: Matched → Cancelled. Reason: other. She called. The road is closed.",
  )
})

test("a long text is cut", () => {
  const { detail: words } = auditWords(log("driver.access.revoked", { reason: `Because ${"it is so ".repeat(80)}` }))
  assert.match(words!, /^Reason: Because it is so .*…$/)
  assert.ok(words!.length < 200, `${words!.length} letters`)
  // A cut never leaves half a character behind.
  assert.doesNotMatch(detail("sos.cancelled", { incidentId: 7, note: "🙏".repeat(400) })!, /[\ud800-\udbff](?![\udc00-\udfff])/)
})

test("an action this page does not know yet is readable all the same", () => {
  assert.deepEqual(auditWords(log("depot.gate_opened", { gateId: 4, secret: { a: 1 } })), { title: "Depot gate opened", detail: null })
  assert.deepEqual(auditWords(log("depot.closed", { previousStatus: "in_use", newStatus: "closed", reason: "Rain" })), { title: "Depot closed", detail: "In use → Closed. Reason: Rain" })
  assert.deepEqual(auditWords(log("wallet.topup", null, { amount: 500 })), { title: "Wallet topup", detail: "₱500.00" })
  assert.equal(auditGroup("depot.gate_opened"), null)
})

test("the line says who did it and who it is about", () => {
  const luna = { targetUserId: "d1", targetEmail: "wilma@example.ph", targetName: "Wilma Accad" }
  assert.deepEqual(auditPeople(log("driver.application.approved", null, luna)), {
    by: { name: "rosa@example.ph", email: null },
    about: { name: "Wilma Accad", email: "wilma@example.ph" },
  })
  assert.deepEqual(auditPeople(log("driver.application.approved", null, { ...luna, actorName: "Rosa Tamayo" })).by, { name: "Rosa Tamayo", email: "rosa@example.ph" })
  // What somebody did for themselves.
  assert.deepEqual(auditPeople(log("sos.raised", null, { ...luna, actorId: "d1", actorEmail: "wilma@example.ph" })), {
    by: { name: "Wilma Accad", email: "wilma@example.ph" },
    about: null,
  })
  // The server writes the driver as the one who did it, but no driver sends the email about an SOS.
  for (const action of ["sos.emailed", "sos.push_throttled"]) {
    assert.deepEqual(auditPeople(log(action, null, { ...luna, actorId: "d1", actorEmail: "wilma@example.ph" })), {
      by: { name: "The system", email: null },
      about: { name: "Wilma Accad", email: "wilma@example.ph" },
    })
  }
  assert.equal(auditPeople(log("fare.policy.updated")).about, null)
})

test("a deleted account is called that", () => {
  const gone = `deleted-${UUID}@deleted.invalid`
  const { by, about } = auditPeople(log("sos.acknowledged", null, { actorEmail: gone, targetUserId: "d1", targetEmail: gone }))
  assert.deepEqual([by, about], [{ name: "Deleted account", email: null }, { name: "Deleted account", email: null }])
  assert.deepEqual(auditPeople(log("sos.acknowledged", null, { actorEmail: null })).by, { name: "Not known", email: null })
})
