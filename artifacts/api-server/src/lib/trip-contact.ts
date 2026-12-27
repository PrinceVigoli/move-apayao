const CONTACT_VISIBLE_STATUSES = new Set(["accepted", "arrived", "in_progress"]);

/** Direct phone contact exists only from accepted pickup through ride end. */
export function isTripContactVisible(status: string): boolean {
  return CONTACT_VISIBLE_STATUSES.has(status);
}

/**
 * Whether a trip answer carries the passenger's profile photo. It is too large
 * for answers the apps ask for every few seconds: the driver reads it once per
 * ride (GET /trips/:id/passenger-photo) and the passenger has it in their
 * profile. Staff keep it for safety review.
 */
export function passengerPhotoVisible(viewer: "passenger" | "driver" | "admin"): boolean {
  return viewer === "admin";
}

/**
 * Final review C-I2: the passenger's profile photo reaches the driver only
 * for an accepted trip that is still active (as the privacy notice says).
 * Null when `driverId` may read it now, otherwise the answer they get.
 */
export function passengerPhotoRefusal(
  trip: { driverId: string | null; status: string; acceptedAt: Date | null },
  driverId: string,
): { status: 403 | 409; error: string } | null {
  // A ride that ended during the offer still names the driver who was asked.
  const onlyAsked = trip.status === "cancelled" && trip.acceptedAt === null;
  if (trip.driverId !== driverId || onlyAsked) return { status: 403, error: "Forbidden" };
  if (isTripContactVisible(trip.status)) return null;
  return { status: 409, error: "The passenger's photo is available from when you accept the ride until it ends." };
}
