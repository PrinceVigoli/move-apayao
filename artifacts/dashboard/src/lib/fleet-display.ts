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
  return { text: `Trip #${trip.id} to ${trip.dropoffAddress ?? "destination"}`, showTripsLink: true }
}

/** The line under the Fleet Map title: whose drivers the map shows. */
export function fleetScopeLine(user: { role?: string | null; municipality?: string | null } | null | undefined): string | null {
  if (user?.role !== "municipal_admin") return null
  return user.municipality
    ? `Drivers registered in ${user.municipality}`
    : "Drivers registered in your municipality"
}
