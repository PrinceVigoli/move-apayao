/**
 * The driver can rate the passenger of a finished ride, once. `ride`: the
 * server's answer, read since the app was started (rule 16); undefined before.
 */
export function canRatePassenger(ride: { trip: { status: string }; myRating?: unknown } | undefined): boolean {
  return ride?.trip.status === "completed" && !ride.myRating;
}
