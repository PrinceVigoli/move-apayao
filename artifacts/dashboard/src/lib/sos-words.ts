/**
 * What the pages of an SOS say in words. Pure, so it is tested without a
 * browser. The facts (the nearest place, who is on board) come from the server.
 */
import type { AdminSosNear } from "@workspace/api-client-react"

/** Up to here the driver is "near" the place; a direction would say more than the phone knows. */
const NEAR_M = 150

/** "450 m", "1.8 km" */
function distanceWords(meters: number): string {
  const rounded = Math.round(meters / 50) * 50
  return rounded < 1000 ? `${rounded} m` : `${(meters / 1000).toFixed(1)} km`
}

/** "About 1.8 km southwest of Tumog, Luna", or null when no place of our list is near. */
export function placeWords(near: AdminSosNear | null | undefined): string | null {
  if (!near) return null
  const place = `${near.name}, ${near.municipality}`
  return near.distanceM <= NEAR_M ? `Near ${place}` : `About ${distanceWords(near.distanceM)} ${near.direction} of ${place}`
}
