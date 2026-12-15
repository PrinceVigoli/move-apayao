export type DistanceSource = "gps" | "gps_partial" | "no_gps" | null | undefined

/** Kilometres for a report cell: "~" when only part of the trail was tracked, an em dash when none was. */
export function formatKm(km: number | null | undefined, source: DistanceSource): string {
  if (source === "no_gps" || km == null) return "\u2014"
  const text = `${km.toFixed(1)} km`
  return source === "gps_partial" ? `~${text}` : text
}
