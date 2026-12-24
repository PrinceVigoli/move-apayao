/**
 * The e-jeep "Road line" card's rules and words (release 2 contract, 4.8 and
 * 9.6). Pure, except `runRoadLineAction`, which makes the one server call. The
 * server finds, splits and measures the line; nothing here works out a road.
 */
import {
  buildFixedLoopRoadLineFromSavedLoop,
  confirmFixedLoopRoadLine,
  rebuildFixedLoopRoadLine,
  type AdminFixedLoopService,
  type AdminFixedLoopServiceRoadLines,
  type FixedLoopRoadLineView,
  type FixedLoopStop,
} from "@workspace/api-client-react"
import { DIRECTION_ROUTE, type StopDirection } from "./ejeep-stops"

export type RoadLines = AdminFixedLoopServiceRoadLines
export type RoadDirection = keyof RoadLines
export type RoadLineAction = "saved_loop" | "build" | "confirm"

export const ROAD_DIRECTIONS: readonly RoadDirection[] = ["outbound", "return"]

/** The stop list each direction rides. */
export const ROAD_STOPS: Record<RoadDirection, StopDirection> = { outbound: "outboundStops", return: "returnStops" }

export const roadDirectionLabel = (direction: RoadDirection) => DIRECTION_ROUTE[ROAD_STOPS[direction]]

/** Each direction needs its own "Yes", so its tab says where it stands. */
export const ROAD_LINE_BADGE: Record<FixedLoopRoadLineView["status"], { label: string; tone: "neutral" | "warning" | "success" }> = {
  none: { label: "No line", tone: "neutral" },
  needs_check: { label: "Check it", tone: "warning" },
  confirmed: { label: "Confirmed", tone: "success" },
  does_not_fit: { label: "Does not match", tone: "warning" },
}

export const UNSAVED_TEXT = "Save or discard your stop changes first."
export const ASK_TEXT = "Passengers can't pick a spot until you check the new line. Build it?"

const ACTION_LABEL: Record<RoadLineAction, string> = {
  saved_loop: "Use the saved loop road",
  build: "Build from stops",
  confirm: "Yes, this is the road",
}

export interface RoadLineState {
  text: string
  /** The first one is the main button. */
  buttons: { action: RoadLineAction; label: string }[]
  notes: string[]
}

const MANILA_DAY = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Asia/Manila",
})

function confirmedText(line: FixedLoopRoadLineView): string {
  const at = line.confirmedAt ? new Date(line.confirmedAt) : null
  const date = at && !Number.isNaN(at.getTime()) ? ` ${MANILA_DAY.format(at)}` : ""
  const km = line.lengthM === null ? "" : ` ${(line.lengthM / 1000).toFixed(1)} km.`
  return `Confirmed${date}.${km} Passengers can be picked up anywhere on this line.`
}

/** What the card says and offers for one direction. */
export function roadLineState(line: FixedLoopRoadLineView): RoadLineState {
  const state = (text: string, actions: RoadLineAction[]): RoadLineState => ({
    text,
    buttons: actions.map((action) => ({ action, label: ACTION_LABEL[action] })),
    notes: roadLineNotes(line),
  })
  // The server refuses a build while pins are missing, so it is offered only when they are all there.
  const build: RoadLineAction[] = line.stopsReady ? ["build"] : []
  switch (line.status) {
    case "needs_check":
      return state(
        "Is this the road the e-jeep takes? Passengers can't pick a spot on the road until you confirm.",
        line.polyline && line.builtAt ? ["confirm", "saved_loop"] : ["saved_loop"],
      )
    case "confirmed":
      return state(confirmedText(line), build)
    case "does_not_fit":
      return state("The stops no longer match this road. Check the pins, or make the line again.", ["saved_loop"])
    default:
      return state("No road line yet. Passengers can still choose a stop.", ["saved_loop", ...build])
  }
}

function roadLineNotes(line: FixedLoopRoadLineView): string[] {
  if (line.status === "none") return []
  const missing =
    line.missingStops.length > 0 && line.status !== "does_not_fit"
      ? [`No map pin yet: ${line.missingStops.join(", ")}. The line still works.`]
      : []
  return [
    ...missing,
    ...line.farStops.map((s) => `${s.name}'s pin is ${Math.round(s.distanceM)} m from the road. Check the pin.`),
  ]
}

/**
 * Whether an action would take away a confirmed line, in either direction: a
 * build replaces every direction whose stops are all pinned, and the saved
 * loop keeps a confirmation only when the line already came from it.
 */
export function asksFirst(action: RoadLineAction, lines: RoadLines): boolean {
  if (action === "confirm") return false
  return ROAD_DIRECTIONS.some((direction) => {
    const line = lines[direction]
    if (line.status !== "confirmed") return false
    return action === "build" ? line.stopsReady : line.source !== "saved_loop"
  })
}

/** Makes the action's one server call and gives back the service as it is now. */
export async function runRoadLineAction(
  action: RoadLineAction,
  direction: RoadDirection,
  line: FixedLoopRoadLineView,
): Promise<AdminFixedLoopService> {
  switch (action) {
    case "saved_loop":
      return (await buildFixedLoopRoadLineFromSavedLoop()).service
    case "build":
      return (await rebuildFixedLoopRoadLine()).service
    case "confirm":
      // The line on screen: the server refuses if another one took its place.
      return (await confirmFixedLoopRoadLine({ direction, builtAt: line.builtAt ?? "" })).service
  }
}

/** Why an action did not work, told by status and code. */
export function roadLineErrorText(action: RoadLineAction, error: unknown): string {
  const { status, data } = (error ?? {}) as { status?: number; data?: { code?: unknown } | null }
  if (status === 409) {
    switch (data?.code) {
      case "SAVED_LOOP_NOT_FOUND":
        return "The saved loop was not found."
      case "SAVED_LOOP_UNCLEAR":
        return "The saved loop does not match the stops. Check the ASC pin."
      case "STOPS_NEED_PINS":
        return "Every stop in a direction needs a map pin first."
      case "LINE_CHANGED":
        return "The line changed. Check the map again."
    }
  }
  if (status === 503 && action === "build") {
    return "The road service did not answer. Nothing was changed. Try again in a minute."
  }
  if (status === 403) return "Only provincial admins can change the road line."
  return "That did not work. Check your connection and try again."
}

/** The stops with a pin, numbered as in the stop list. */
export function pinnedRouteStops(stops: FixedLoopStop[]) {
  return stops.flatMap((stop, index) =>
    stop.lat == null || stop.lon == null
      ? []
      : [{ name: stop.name, sequence: index + 1, lat: stop.lat, lon: stop.lon }],
  )
}
