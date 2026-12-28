/**
 * The E-trike routes page's rules (pure, so they are unit tested): the route
 * details form, the create and update bodies, the off-switch warning, the
 * drivers an admin may assign, waiting totals, the polled list cache and the
 * error texts.
 * The server is the source of truth; the form checks mirror its zod rules
 * (contract §3: name 1–120 characters, description at most 1000, a fare more
 * than ₱0 and at most ₱1,000 with at most 2 decimals) so a refusal is rare.
 */

import type {
  AdminCreateEtrikeRouteBody,
  AdminEtrikeRoute,
  AdminUpdateEtrikeRouteBody,
  DriverApplication,
  EtrikeWaitStats,
  Municipality,
  ReplaceEtrikeStopsBody,
} from "@workspace/api-client-react"
import { isMunicipality } from "./create-admin"
import { normaliseName } from "./ejeep-stops"
import { maybeSaved } from "./request-error"

/** The list refreshes as often as the Fleet map. */
export const ETRIKE_ROUTES_POLL_MS = 15_000

export const ROUTE_NAME_MAX = 120
export const ROUTE_DESCRIPTION_MAX = 1000
export const ROUTE_FARE_MAX = 1000

/** Passengers waiting now at any stop of the route. */
export function routeWaitingNow(route: Pick<AdminEtrikeRoute, "stops">): number {
  return route.stops.reduce((sum, stop) => sum + stop.waitingCount, 0)
}

/** The details fields as typed. `municipality` is `""` for none. */
export interface RouteDetailsForm {
  name: string
  fare: string
  description: string
  municipality: string
}

/**
 * A Radix `SelectItem` cannot have `value=""`, so the municipality Select
 * works in these values and the form keeps `""` for none.
 */
export const NO_MUNICIPALITY_VALUE = "none"

export function municipalitySelectValue(form: string): string {
  return form === "" ? NO_MUNICIPALITY_VALUE : form
}

export function municipalityFormValue(select: string): string {
  return select === NO_MUNICIPALITY_VALUE ? "" : select
}

export interface RouteDetails {
  name: string
  fare: number
  description: string | null
  municipality: Municipality | null
}

export type RouteDetailsErrors = Partial<Record<"name" | "fare" | "description" | "municipality", string>>

export type RouteDetailsResult = { ok: true; value: RouteDetails } | { ok: false; errors: RouteDetailsErrors }

function parseFare(input: string): { fare: number } | { error: string } {
  const text = input.trim()
  if (!/^-?\d+(\.\d+)?$/.test(text)) return { error: "Enter the fare in pesos, e.g. 15." }
  if ((text.split(".")[1] ?? "").length > 2) return { error: "Use at most 2 decimal places." }
  const fare = Number(text)
  if (fare <= 0) return { error: "The fare must be more than ₱0." }
  if (fare > ROUTE_FARE_MAX) return { error: "The fare must be at most ₱1,000." }
  return { fare }
}

export function validateRouteDetails(form: RouteDetailsForm): RouteDetailsResult {
  const errors: RouteDetailsErrors = {}

  const name = normaliseName(form.name)
  if (name === "") errors.name = "Enter a route name."
  else if (name.length > ROUTE_NAME_MAX) errors.name = `Use at most ${ROUTE_NAME_MAX} characters (now ${name.length}).`

  const fare = parseFare(form.fare)
  if ("error" in fare) errors.fare = fare.error

  const description = form.description.trim()
  if (description.length > ROUTE_DESCRIPTION_MAX) {
    errors.description = `Use at most ${ROUTE_DESCRIPTION_MAX} characters (now ${description.length}).`
  }

  let municipality: Municipality | null = null
  if (form.municipality !== "") {
    if (isMunicipality(form.municipality)) municipality = form.municipality
    else errors.municipality = "Choose a municipality from the list."
  }

  if ("error" in fare || Object.keys(errors).length > 0) return { ok: false, errors }
  return { ok: true, value: { name, fare: fare.fare, description: description === "" ? null : description, municipality } }
}

/** The create body; an empty description or no municipality is left out. */
export function createRouteBody(
  details: RouteDetails,
  stops: ReplaceEtrikeStopsBody["stops"],
): AdminCreateEtrikeRouteBody {
  return {
    name: details.name,
    fare: details.fare,
    ...(details.description !== null ? { description: details.description } : {}),
    ...(details.municipality !== null ? { municipality: details.municipality } : {}),
    stops,
  }
}

/** The details form prefilled from a saved route; no description or municipality is `""`. */
export function detailsFormFor(route: AdminEtrikeRoute): RouteDetailsForm {
  return {
    name: route.name,
    fare: String(route.fare),
    description: route.description ?? "",
    municipality: route.municipality ?? "",
  }
}

/**
 * The update body with only the fields that changed, or null when nothing
 * did. An empty and a missing description are the same; a cleared
 * description or municipality is sent as `null`, which clears it.
 *
 * Pass the route as the Details form was filled from it, not the latest
 * polled route: a field another admin changed since then would otherwise
 * be sent back with this form's older value.
 */
export function updateRouteBody(route: AdminEtrikeRoute, details: RouteDetails): AdminUpdateEtrikeRouteBody | null {
  const body: AdminUpdateEtrikeRouteBody = {}
  if (details.name !== route.name) body.name = details.name
  if (details.fare !== route.fare) body.fare = details.fare
  if (details.description !== (route.description || null)) body.description = details.description
  if (details.municipality !== (route.municipality ?? null)) body.municipality = details.municipality
  return Object.keys(body).length > 0 ? body : null
}

/**
 * The Details form's snapshot after a save: the detail fields just sent
 * replace the snapshot's, so nothing is left to send. Other fields (such as
 * `isActive`) are not details and are left alone.
 */
export function detailsSavedBaseline(baseline: AdminEtrikeRoute, sent: AdminUpdateEtrikeRouteBody): AdminEtrikeRoute {
  const next = { ...baseline }
  if (sent.name !== undefined) next.name = sent.name
  if (sent.fare !== undefined) next.fare = sent.fare
  if (sent.description !== undefined) next.description = sent.description
  if (sent.municipality !== undefined) next.municipality = sent.municipality
  return next
}

/**
 * Asked before the new-route dialog closes with stops already placed on the
 * map, or null when there is nothing to lose.
 */
export function discardNewRouteWarning(stopCount: number): string | null {
  if (stopCount === 0) return null
  const what = stopCount === 1 ? "The stop you placed" : `The ${stopCount} stops you placed`
  return `Close without creating this route? ${what} on the map will be lost.`
}

/** What turning the route off does, shown before the admin confirms. */
export function deactivateWarning(route: Pick<AdminEtrikeRoute, "stops">): string {
  const waiting = routeWaitingNow(route)
  if (waiting === 0) return "No one is waiting on this route. It disappears from the passenger app until you turn it back on."
  const who = waiting === 1 ? "1 passenger waiting on this route is" : `${waiting} passengers waiting on this route are`
  return `${who} told their wait ended. The route disappears from the passenger app until you turn it back on.`
}

/**
 * Drivers the "Assign driver" list may offer: approved, active e-trike
 * drivers who serve no e-trike route yet (the server refuses anyone else),
 * sorted by name.
 */
export function assignableEtrikeDrivers(
  applications: readonly DriverApplication[],
  routes: ReadonlyArray<Pick<AdminEtrikeRoute, "assignments">>,
): DriverApplication[] {
  const assigned = new Set(routes.flatMap((route) => route.assignments.map((a) => a.driverId)))
  const label = (driver: DriverApplication) => driver.fullName ?? driver.email
  return applications
    .filter(
      (driver) =>
        driver.approvalStatus === "approved" &&
        driver.isActive &&
        driver.serviceClass === "etrike" &&
        !assigned.has(driver.userId),
    )
    .sort((a, b) => label(a).localeCompare(label(b), "en"))
}

export interface WaitTotals {
  waitingNow: number
  waits: number
  served: number
  expired: number
  cancelled: number
}

/** The waiting table's footer: each column summed over the stops. */
export function waitTotals(stats: EtrikeWaitStats): WaitTotals {
  const totals: WaitTotals = { waitingNow: 0, waits: 0, served: 0, expired: 0, cancelled: 0 }
  for (const stop of stats.stops) {
    totals.waitingNow += stop.waitingNow
    totals.waits += stop.waits
    totals.served += stop.served
    totals.expired += stop.expired
    totals.cancelled += stop.cancelled
  }
  return totals
}

type RouteList = { routes: AdminEtrikeRoute[] }

/**
 * The polled list with `route` in it: replaces the route with the same id,
 * else appends it. A list not loaded yet stays unloaded.
 */
export function upsertRouteInList(old: RouteList | undefined, route: AdminEtrikeRoute): RouteList | undefined {
  if (!old) return undefined
  const found = old.routes.some((r) => r.id === route.id)
  return { ...old, routes: found ? old.routes.map((r) => (r.id === route.id ? route : r)) : [...old.routes, route] }
}

interface ApiErrorLike {
  status?: number
  data?: { error?: unknown; code?: unknown } | null
}

const CODE_TEXT = new Map<string, string>([
  ["STOPS_VERSION_CONFLICT", "Another admin changed these stops. Load the latest stops, then make your change again."],
  ["ALREADY_ASSIGNED", "This driver already serves an e-trike route. Remove them from that route first."],
  ["EJEEP_VEHICLE", "This vehicle runs the e-jeep and can't be removed here."],
])

/**
 * The text for a failed admin e-trike call: the contract code's text, else the
 * server's own, else `fallback`. What the server says about a fault that it did
 * not expect is no help (see request-error.ts).
 */
export function etrikeAdminErrorText(error: unknown, fallback: string): string {
  const data = (error as ApiErrorLike | null)?.data
  const codeText = typeof data?.code === "string" ? CODE_TEXT.get(data.code) : undefined
  if (codeText !== undefined) return codeText
  return typeof data?.error === "string" && data.error.trim() && data.error !== "Internal server error" ? data.error : fallback
}

/**
 * What a failed change of a route, or a new one, says. Without an answer
 * nobody knows whether it was saved. The list is read again and shows it; a
 * new route that is sent twice would be there twice.
 */
export function etrikeChangeErrorText(error: unknown, fallback: string): string {
  return maybeSaved(error)
    ? "It is not sure that this was saved. Look in the list before you press again."
    : etrikeAdminErrorText(error, fallback)
}
