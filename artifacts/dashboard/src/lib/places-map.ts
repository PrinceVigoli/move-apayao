/** The rules of the Places map that need no browser. */
export type PinTone = "barangay" | "school" | "other" | "hidden"
export interface MapPin { id: string; lat: number; lon: number; tone: PinTone }

/** One place to change the picture server: OpenStreetMap promises nothing and may block a site without notice. */
export const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
export const MAP_CREDIT =
  '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>'

// success, info and primary of index.css as hex: Leaflet writes them into SVG attributes.
export const PIN_FILL: Record<PinTone, string> = { barangay: "#1c6e49", school: "#11629c", other: "#ee421b", hidden: "#8d938f" }

export const dotStyle = (tone: PinTone, open: boolean) => ({
  radius: open ? 9 : 6, weight: open ? 3 : 2, color: open ? "#0f291d" : "#ffffff", fillColor: PIN_FILL[tone], fillOpacity: 1,
})

/** The pins within `reach` pixels of a tap, nearest first. */
export function pinsAt(pins: { id: string; x: number; y: number }[], x: number, y: number, reach: number): string[] {
  return pins
    .map((p) => ({ id: p.id, far: Math.hypot(p.x - x, p.y - y) }))
    .filter((p) => p.far <= reach)
    .sort((a, b) => a.far - b.far)
    .map((p) => p.id)
}

/** What a tap opens: the nearest pin, or the next one when that is open already (some places share one point). */
export function pinToOpen(hits: string[], openId: string | null): string | null {
  return hits[(hits.indexOf(openId ?? "") + 1) % hits.length] ?? null
}

/** The edge of the area, measured like haversineKm on the server. */
export function circleRing(lat: number, lon: number, radiusM: number, points = 90): [number, number][] {
  const rad = Math.PI / 180, r = radiusM / 6_371_008.8, la = lat * rad
  return Array.from({ length: points }, (_, i) => {
    const turn = (i / points) * 2 * Math.PI
    const la2 = Math.asin(Math.sin(la) * Math.cos(r) + Math.cos(la) * Math.sin(r) * Math.cos(turn))
    const lo2 = lon * rad + Math.atan2(Math.sin(turn) * Math.sin(r) * Math.cos(la), Math.cos(r) - Math.sin(la) * Math.sin(la2))
    return [la2 / rad, lo2 / rad]
  })
}

/** An arrow key as pixels; with Shift one pixel at a time. */
export function arrowStep(key: string, fine: boolean): [number, number] | null {
  const n = fine ? 1 : 10
  const steps: Record<string, [number, number]> = { ArrowLeft: [-n, 0], ArrowRight: [n, 0], ArrowUp: [0, -n], ArrowDown: [0, n] }
  return steps[key] ?? null
}
