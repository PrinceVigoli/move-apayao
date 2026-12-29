import { useQuery } from "@tanstack/react-query"
import { customFetch } from "@workspace/api-client-react"

/**
 * Shared data layer for the admin fleet view. Backed by
 * GET /api/admin/drivers/live — every driver with last-known position,
 * computed status (on_trip / available / offline-or-stale), and their
 * active trip if any. Used by both the Fleet Map page and the Drivers page,
 * polled on an interval (dashboard-appropriate; one operator watching many
 * drivers doesn't need per-driver SSE streams the way passenger tracking
 * does).
 */

export type FleetDriverStatus = "on_trip" | "available" | "offline"

export interface FleetDriver {
  userId: string
  fullName: string | null
  phone: string | null
  vehicleType: string
  capacity: number
  plateNumber: string | null
  serviceClass: "ejeep" | "ctrike" | "etrike"
  /** A Municipality value, or null until the driver chooses one (Part 14). */
  municipality: string | null
  rating: number
  totalTrips: number
  vehicleId: string | null
  /**
   * Null only when the driver has no fix. A municipal admin gets only their
   * own town's drivers, positions included (owner ruling 2026-12-17).
   */
  lat: number | null
  lon: number | null
  lastLocationAt: string | null
  lastSeenSecondsAgo: number | null
  locationSource: "iot_gps" | "smartphone_gps" | null
  smartphoneLastLocationAt: string | null
  smartphoneLastSeenSecondsAgo: number | null
  status: FleetDriverStatus
  /** `dropoffAddress` (the passenger's position) is always null for a municipal admin. */
  activeTrip: { id: number; status: string; dropoffAddress: string | null } | null
}

export interface LiveDriversResponse {
  drivers: FleetDriver[]
  generatedAt: string
}

export function useLiveDrivers(options?: { pollMs?: number | false }) {
  const pollMs = options?.pollMs ?? 6000
  return useQuery({
    queryKey: ["admin-drivers-live"],
    queryFn: () => customFetch<LiveDriversResponse>("/api/admin/drivers/live"),
    refetchInterval: pollMs,
    refetchIntervalInBackground: false,
    staleTime: typeof pollMs === "number" ? Math.floor(pollMs / 2) : 30_000,
  })
}

export function secondsSince(at: number): number {
  return Math.max(0, Math.round((Date.now() - at) / 1000))
}

/**
 * The server counts up to its answer. For a list that is not updating any more
 * the age of the list, in seconds, must come on top.
 */
export function formatLastSeen(seconds: number | null, listAge = 0): string {
  if (seconds == null) return "never"
  const ago = seconds + listAge
  if (ago < 60) return `${ago}s ago`
  if (ago < 3600) return `${Math.round(ago / 60)}m ago`
  return `${Math.round(ago / 3600)}h ago`
}
