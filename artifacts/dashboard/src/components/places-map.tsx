/** The map of the Places page: OpenStreetMap pictures drawn by Leaflet. No other file touches Leaflet. */
import { useEffect, useRef, useState } from "react"
import type { PlacesArea } from "@workspace/api-client-react"
import type * as Leaflet from "leaflet" // types only: Leaflet itself reads `window` while it loads
import { Minus, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { MAP_CREDIT, TILE_URL, arrowStep, circleRing, dotStyle, pinToOpen, pinsAt, type MapPin } from "@/lib/places-map"

export interface PlacesMapProps {
  /** Keep the array the same between renders (useMemo). */
  pins: MapPin[]
  openId: string | null
  /** The pin of the form; null shows none. */
  draft: { lat: number; lon: number } | null
  /** While true a tap sets the pin of the form, otherwise it opens a place. */
  placing: boolean
  /** Moves the map here; the same place again needs a new `seq`. */
  goTo: { lat: number; lon: number; seq: number } | null
  /** Read once, when the map is created. */
  area: PlacesArea
  onOpen: (id: string) => void
  onPlace: (lat: number, lon: number) => void
  className?: string
}

const PIN = `<svg xmlns="http://www.w3.org/2000/svg" width="38" height="44" viewBox="0 0 38 44" aria-hidden="true"><path d="M19 42C14.5 35.5 4 26 4 17a15 15 0 1 1 30 0c0 9-10.5 18.5-15 25Z" fill="#ee421b" stroke="#fff" stroke-width="3"/><circle cx="19" cy="17" r="6" fill="#fff"/></svg>`

type Live = { L: typeof Leaflet; map: Leaflet.Map; dots: Map<string, Leaflet.CircleMarker> }

export function PlacesMap(props: PlacesMapProps) {
  const { pins, openId, draft, placing, goTo, area, className } = props
  const box = useRef<HTMLDivElement>(null)
  const pin = useRef<Leaflet.Marker | null>(null)
  const now = useRef(props)
  const [live, setLive] = useState<Live | null>(null)
  const [trouble, setTrouble] = useState(false)

  useEffect(() => { now.current = props })

  // 1. Create the map once.
  useEffect(() => {
    const end = new AbortController()
    let map: Leaflet.Map | undefined
    let watch: ResizeObserver | undefined
    Promise.all([import("leaflet"), import("leaflet/dist/leaflet.css")]).then(([L]) => {
      const el = box.current
      if (end.signal.aborted || !el) return
      const moving = !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      const m = (map = L.map(el, {
        minZoom: 9, maxZoom: 19, zoomControl: false, doubleClickZoom: false, boxZoom: false, scrollWheelZoom: false,
        zoomAnimation: moving, fadeAnimation: moving, inertia: moving,
        renderer: L.svg({ padding: 1 }), // with less, the grey outside is cut off while the map is dragged
      }))
      m.fitBounds(L.latLng(area.lat, area.lon).toBounds(area.radiusKm * 2000))
      m.attributionControl.setPrefix(false)
      // Leaflet focuses the box on every press. Without preventScroll the content area jumps and the pin lands elsewhere;
      // focusVisible (not in TypeScript's list yet) keeps the ring for the keyboard.
      el.focus = () => HTMLElement.prototype.focus.call(el, { preventScroll: true, focusVisible: false } as FocusOptions)

      let seen = false
      L.tileLayer(TILE_URL, { maxZoom: 19, attribution: MAP_CREDIT })
        .on("tileload", () => { seen = true; setTrouble(false) })
        .on("tileerror", () => { if (!seen) setTrouble(true) })
        .addTo(m)
      const ring = circleRing(area.lat, area.lon, area.radiusKm * 1000)
      const world: [number, number][] = [[-85, -180], [-85, 180], [85, 180], [85, -180]]
      L.polygon([world, ring], { stroke: false, fillColor: "#0f291d", fillOpacity: 0.18, interactive: false }).addTo(m)
      L.polygon(ring, { color: "#0f291d", weight: 1.5, dashArray: "6 5", fill: false, interactive: false }).addTo(m)

      m.on("click", (e) => {
        const { placing, pins, openId, onPlace, onOpen } = now.current
        if (placing) return onPlace(e.latlng.lat, e.latlng.lng)
        const tap = m.project(e.latlng)
        const id = pinToOpen(pinsAt(pins.map((p) => ({ id: p.id, ...m.project([p.lat, p.lon]) })), tap.x, tap.y, 18), openId)
        if (id) onOpen(id)
      })
      // Wheel: one level for every 100 px. Leaflet's own way jumps five levels on one flick over a laptop's touch pad.
      let turn = 0, last = 0, busy = false, at = L.point(0, 0)
      const step = () => {
        const by = -Math.sign(turn), to = m.getZoom() + by
        if (busy || Math.abs(turn) < 100) return
        turn += by * 100
        if (to < m.getMinZoom() || to > m.getMaxZoom()) return
        busy = true
        m.setZoomAround(at, to)
      }
      m.on("zoomend", () => { busy = false; step() })
      el.addEventListener("wheel", (e) => {
        e.preventDefault()
        if (e.timeStamp - last > 300) turn = 0
        last = e.timeStamp
        at = m.mouseEventToContainerPoint(e)
        turn += e.deltaY * (e.deltaMode ? 40 : 1)
        step()
      }, { passive: false, signal: end.signal })
      watch = new ResizeObserver(() => m.invalidateSize()) // Leaflet itself only notices a new window size
      watch.observe(el)
      setLive({ L, map: m, dots: new Map() })
    }, () => setTrouble(true))
    return () => { end.abort(); watch?.disconnect(); map?.remove(); setLive(null) }
  }, [])

  // 2. The dots: known ones are changed, new ones added, missing ones removed.
  useEffect(() => {
    if (!live) return
    const { L, map, dots } = live
    const keep = new Set(pins.map((p) => p.id))
    for (const [id, dot] of dots) if (!keep.has(id)) { dot.remove(); dots.delete(id) }
    for (const p of pins) {
      const style = dotStyle(p.tone, p.id === openId)
      const dot = dots.get(p.id)
      if (dot) dot.setLatLng([p.lat, p.lon]).setStyle(style)
      else dots.set(p.id, L.circleMarker([p.lat, p.lon], { ...style, interactive: false }).addTo(map))
    }
    if (openId) dots.get(openId)?.bringToFront()
  }, [live, pins, openId])

  // 3. The pin of the form: one marker for as long as there is a draft.
  const hasDraft = draft !== null
  useEffect(() => {
    if (!live || !hasDraft) return
    const { L, map } = live
    const start = now.current.draft!
    const m = L.marker([start.lat, start.lon], {
      icon: L.divIcon({ className: "", html: PIN, iconSize: [38, 44], iconAnchor: [19, 42] }), // no picture files
      draggable: true, autoPan: true, title: "Drag this pin, or move it with the arrow keys",
    })
    const tell = () => { const { lat, lng } = m.getLatLng(); now.current.onPlace(lat, lng) }
    m.on("dragend", tell).addTo(map)
    m.getElement()!.addEventListener("keydown", (e) => {
      const step = arrowStep(e.key, e.shiftKey)
      if (!step) return
      e.preventDefault() // or the page scrolls; the map itself only listens while the box has the focus
      m.setLatLng(map.containerPointToLatLng(map.latLngToContainerPoint(m.getLatLng()).add(step)))
      tell()
    })
    pin.current = m
    return () => { m.remove(); pin.current = null }
  }, [live, hasDraft])
  useEffect(() => {
    if (!live || !draft) return
    const at: [number, number] = [draft.lat, draft.lon]
    pin.current?.setLatLng(at)
    // A typed position can lie outside the picture. A half typed one is far away ("1", "12"): the map stays.
    if (!live.map.getBounds().contains(at) && live.map.distance(at, [area.lat, area.lon]) < 100_000) live.map.panTo(at)
  }, [live, draft?.lat, draft?.lon])

  // 4. Go to a place chosen in the list.
  useEffect(() => {
    if (live && goTo) live.map.setView([goTo.lat, goTo.lon], Math.max(live.map.getZoom(), 15))
  }, [live, goTo?.seq])

  return (
    <div className={cn("relative isolate min-h-0 flex-1 bg-muted", className)}>
      <div ref={box} role="application" aria-label="Map. Arrow keys move it, plus and minus zoom." className="peer absolute inset-0"
        style={{ outline: "none", fontFamily: "inherit", cursor: placing ? "crosshair" : undefined }} />
      <div aria-hidden className="pointer-events-none absolute inset-0 z-[1000] peer-focus-visible:ring-[3px] peer-focus-visible:ring-inset peer-focus-visible:ring-ring" />
      <div className="absolute right-3 top-3 z-[1000] flex flex-col gap-1">
        <Button type="button" variant="outline" size="icon" aria-label="Zoom in" onClick={() => live?.map.zoomIn()}><Plus /></Button>
        <Button type="button" variant="outline" size="icon" aria-label="Zoom out" onClick={() => live?.map.zoomOut()}><Minus /></Button>
      </div>
      {trouble && <p role="status" className="absolute inset-x-3 bottom-8 z-[1000] rounded-md border bg-card px-3 py-2 text-sm">The map pictures do not load. The list and typed coordinates still work.</p>}
    </div>
  )
}
