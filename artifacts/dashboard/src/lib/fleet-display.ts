/**
 * What the Fleet Map shows about a driver's active trip, per viewer. Pure, so
 * it is tested without the map.
 *
 * A provincial admin sees the trip number, the passenger's drop-off address
 * and a link to the Trips page. A municipal admin (owner ruling 2026-12-17,
 * "Allow map positions") sees their own town's drivers on the map but never
 * a passenger's position, and has no Trips page: the server sends a null
 * drop-off for them, and the popup shows no trip line (the status already
 * says "On trip").
 */

import { formatLastSeen, type FleetDriver, type FleetDriverStatus } from "./fleet"

export interface ActiveTripLine {
  text: string
  /** Link to /trips: only for a viewer who may open it. */
  showTripsLink: boolean
}

export function activeTripLine(
  trip: { id: number; dropoffAddress: string | null } | null | undefined,
  options: { provincial: boolean },
): ActiveTripLine | null {
  if (!trip || !options.provincial) return null
  return { text: `Trip #${trip.id}${trip.dropoffAddress ? ` to ${trip.dropoffAddress}` : ""}`, showTripsLink: true }
}

export function positionSourceText(source: FleetDriver["locationSource"]): string {
  if (source === "iot_gps") return "Position from the GPS device in the vehicle"
  if (source === "smartphone_gps") return "Position from the driver's phone"
  return "No position yet"
}

export function seenText(secondsAgo: number | null, listAge = 0): string {
  return secondsAgo == null ? "never seen" : `seen ${formatLastSeen(secondsAgo, listAge)}`
}

/** The line under the Fleet Map title: whose drivers the map shows. */
export function fleetScopeLine(user: { role?: string | null; municipality?: string | null } | null | undefined): string | null {
  if (user?.role !== "municipal_admin") return null
  return user.municipality
    ? `Drivers registered in ${user.municipality}`
    : "Drivers registered in your municipality"
}

/** A driver nobody has rated is stored with 0. That is no rating: passengers give 1 to 5. */
export function ratingText(rating: number): { text: string; spoken: string } {
  return rating > 0
    ? { text: rating.toFixed(1), spoken: `Rating ${rating.toFixed(1)} out of 5` }
    : { text: "—", spoken: "No rating" }
}

export type FleetVehicleFilter = "all" | "ejeep" | "etrike" | "ctrike"

type StatusFilter = "all" | FleetDriverStatus

export function matchesVehicleFilter(driver: Pick<FleetDriver, "serviceClass">, filter: FleetVehicleFilter): boolean {
  return filter === "all" || driver.serviceClass === filter
}

/** Each chip group counts the drivers that pass the other group's filter. */
export function fleetFilterCounts(
  drivers: ReadonlyArray<Pick<FleetDriver, "status" | "serviceClass">>,
  filters: { status: StatusFilter; vehicle: FleetVehicleFilter },
): { status: Record<StatusFilter, number>; vehicle: Record<FleetVehicleFilter, number> } {
  const status: Record<StatusFilter, number> = { all: 0, available: 0, on_trip: 0, offline: 0 }
  const vehicle: Record<FleetVehicleFilter, number> = { all: 0, ejeep: 0, etrike: 0, ctrike: 0 }
  for (const driver of drivers) {
    if (matchesVehicleFilter(driver, filters.vehicle)) {
      status.all += 1
      status[driver.status] += 1
    }
    if (filters.status === "all" || driver.status === filters.status) {
      vehicle.all += 1
      vehicle[driver.serviceClass] += 1
    }
  }
  return { status, vehicle }
}
