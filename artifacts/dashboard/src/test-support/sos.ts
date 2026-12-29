import type { AdminSos, AdminSosLocation, EmergencyPhone } from "@workspace/api-client-react"

/** Wilma's phone, 20 seconds after it sent a place southwest of Tumog in Luna. */
export const aPlace = (over: Partial<AdminSosLocation> = {}): AdminSosLocation => ({
  lat: 18.3098,
  lon: 121.366,
  capturedAt: "2026-12-28T10:06:40.000Z",
  ageSeconds: 20,
  stale: false,
  near: { name: "Tumog", municipality: "Luna", distanceM: 1_840, direction: "southwest" },
  ...over,
})

/** An SOS that nobody has taken yet, from 6:05 PM on 28 December 2026 in Manila, as the province reads it. */
export const anSos = (over: Partial<AdminSos> = {}): AdminSos => ({
  id: 7,
  status: "open",
  createdAt: "2026-12-28T10:05:00.000Z",
  note: null,
  driver: { id: "driver-1", name: "Wilma Accad", phone: "09170001109", municipality: "Luna" },
  service: "ctrike",
  plate: "CT-122",
  trip: { id: 410, status: "in_progress" },
  run: null,
  walkUp: null,
  people: { count: 3, state: "on_board" },
  orderedBy: "Carla Bangayan",
  latestLocation: aPlace(),
  acknowledgedBy: null,
  acknowledgedAt: null,
  resolvedAt: null,
  resolvedBy: null,
  cancelledByReporter: false,
  closingResult: null,
  closingNote: null,
  ...over,
})

export const takenSos = (over: Partial<AdminSos> = {}): AdminSos =>
  anSos({
    status: "reviewing",
    acknowledgedBy: { id: "admin-1", name: "Rosa Tamayo" },
    acknowledgedAt: "2026-12-28T10:07:00.000Z",
    ...over,
  })

export const closedSos = (over: Partial<AdminSos> = {}): AdminSos =>
  takenSos({
    status: "resolved",
    resolvedAt: "2026-12-28T10:20:00.000Z",
    resolvedBy: { id: "admin-1", name: "Rosa Tamayo" },
    closingResult: "help_came",
    closingNote: "The Luna police brought her home.",
    ...over,
  })

/** 6:07 PM in Manila, two minutes after the SOS. */
export const SOS_NOW = Date.parse("2026-12-28T10:07:00.000Z")

export const aHelpNumber = (area: EmergencyPhone["area"], kind: EmergencyPhone["kind"], phone: string | null): EmergencyPhone => ({
  area,
  kind,
  phone,
  updatedAt: phone ? "2026-12-20T02:00:00.000Z" : null,
  updatedByArea: phone ? "province" : null,
})

/** The same SOS from a server without the new fields: they are missing, not null. */
export function fromOlderServer(sos: AdminSos): AdminSos {
  const { service, walkUp, people, orderedBy, resolvedBy, closingResult, closingNote, latestLocation, ...known } = sos
  if (!latestLocation) return { ...known, latestLocation } as AdminSos
  const { near, ...location } = latestLocation
  return { ...known, latestLocation: location } as AdminSos
}
