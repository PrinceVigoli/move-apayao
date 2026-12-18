export type DistanceSource =
  | "gps"
  | "gps_partial"
  | "no_gps"
  | "osrm_match"
  | "osrm_partial"
  | null
  | undefined

/** Fully measured: GPS points throughout, or road-matched by OSRM throughout. */
export function isFullyMeasured(source: DistanceSource): boolean {
  return source === "gps" || source === "osrm_match"
}

/** Kilometres for a report cell: "~" when only part of the trail was tracked, an em dash when none was. */
export function formatKm(km: number | null | undefined, source: DistanceSource): string {
  if (source === "no_gps" || km == null) return "—"
  const text = `${km.toFixed(1)} km`
  return source === "gps_partial" || source === "osrm_partial" ? `~${text}` : text
}
