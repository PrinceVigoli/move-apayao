const CONTACT_VISIBLE_STATUSES = new Set(["accepted", "arrived", "in_progress"]);

/** Direct phone contact exists only from accepted pickup through ride end. */
export function isTripContactVisible(status: string): boolean {
  return CONTACT_VISIBLE_STATUSES.has(status);
}

/**
 * Final review C-I2: the passenger's profile photo reaches the driver only
 * for an accepted trip that is still active (as the privacy notice says).
 * The passenger always sees their own; staff keep it for safety review.
 */
export function passengerPhotoVisible(viewer: "passenger" | "driver" | "admin", status: string): boolean {
  return viewer !== "driver" || isTripContactVisible(status);
}
