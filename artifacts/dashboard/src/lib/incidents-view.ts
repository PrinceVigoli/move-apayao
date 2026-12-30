/**
 * What the page of reports shows each role (owner ruling 2026-12-17, "Yes, own
 * town") and its words. Pure, so both are tested. The server is the source of
 * truth: `GET /incidents` gives a municipal admin only SOS in their own town and
 * any other `type` filter an empty list, and `PATCH /incidents/:id` is
 * provincial only. The page just doesn't offer what the server refuses.
 */
import type { IncidentReport, IncidentType, UpdateIncidentBody } from "@workspace/api-client-react"
import { humanizeStatus, statusDisplay, type StatusDisplay } from "./status-display"

const TYPE_LABELS: Readonly<Record<IncidentType, string>> = {
  accident: "Accident",
  flood: "Flood",
  fleet_issue: "Vehicle problem",
  safety_report: "Safety report",
  chat_report: "Chat report",
  sos: "SOS",
}

export const INCIDENT_TYPES = Object.keys(TYPE_LABELS) as IncidentType[]

/** "Flood"; also readable for a type this page does not know yet. */
export function incidentTypeLabel(type: string): string {
  return Object.hasOwn(TYPE_LABELS, type) ? TYPE_LABELS[type as IncidentType] : humanizeStatus(type)
}

/** The same inside a sentence: "flood", but "SOS". */
export function incidentTypeWord(type: string): string {
  return type === "sos" ? TYPE_LABELS.sos : incidentTypeLabel(type).toLowerCase()
}

export interface IncidentsView {
  /** What the list holds: "sos" for a municipal admin, else the chosen type; null is everything but SOS. */
  type: string | null
  /** The type filter select is shown (not for a municipal admin: it is SOS history only). */
  showTypeFilter: boolean
  /** Reports that are no SOS can be changed on this page. */
  canChangeStatus: boolean
  title: string
  description: string
  /** What the list holds, as in "The reports could not be loaded". */
  noun: string
  emptyText: string
  /** The status filter. An SOS is taken and closed, so a list of only SOS has its own words. */
  statusLabels: Readonly<Record<IncidentReport["status"], string>>
}

export function incidentsViewFor(
  role: string | null | undefined,
  /** The type filter the user chose (null: all). Ignored for a municipal admin. */
  chosenType: string | null,
): IncidentsView {
  const isTown = role === "municipal_admin"
  const type = isTown ? "sos" : chosenType
  const common = { type, showTypeFilter: !isTown, canChangeStatus: !isTown }
  return type === "sos"
    ? {
        ...common,
        title: "SOS history",
        description: isTown
          ? "Past and current SOS from drivers who are registered in your town."
          : "Past and current SOS from all drivers.",
        noun: "SOS",
        emptyText: isTown ? "No SOS from your town yet" : "No SOS yet",
        statusLabels: { open: "Not taken yet", reviewing: "Being taken care of", resolved: "Closed" },
      }
    : {
        ...common,
        title: "Reports from people",
        description: "Accidents, floods, vehicle problems, safety reports and messages from a chat, sent by drivers and passengers.",
        noun: "reports",
        emptyText: "No reports yet",
        statusLabels: { open: "Open", reviewing: "Reviewing", resolved: "Resolved" },
      }
}

type Row = Pick<IncidentReport, "type" | "status" | "cancelledByReporter">

export type StatusChoice = "all" | IncidentReport["status"]

/**
 * Whether the list shows this report. The answer of the server can hold more: a
 * report that was changed a moment ago, and from an older server also the SOS
 * and every status.
 */
export function isShown({ type, status }: Row, view: IncidentsView, chosen: StatusChoice): boolean {
  return (view.type === null ? type !== "sos" : type === view.type) && (chosen === "all" || status === chosen)
}

export function reportStatus({ type, status, cancelledByReporter }: Row): StatusDisplay {
  if (type !== "sos") return statusDisplay("incidentStatus", status)
  if (status === "open") return { label: "Nobody has taken it yet", tone: "danger" }
  if (status === "reviewing") return { label: "Somebody takes care of it", tone: "warning" }
  return { label: cancelledByReporter ? "The driver ended it" : "Closed", tone: "neutral" }
}

/** For an SOS that is not closed: who may close it. */
export function whoMayClose({ type, status }: Row, view: IncidentsView): string | null {
  if (type !== "sos" || status === "resolved") return null
  return view.canChangeStatus ? "You can close it on its page." : "Only the provincial office can close it."
}

/** The most that the server sends at once. */
export const REPORTS_AT_ONCE = 100

const counted = (count: number, { type }: IncidentsView) =>
  `${count} ${type === "sos" ? "SOS" : count === 1 ? "report" : "reports"}`

/** "2 open in the latest 50", or "3 reports" when a status is chosen; null for an empty list. */
export function reportCountText(
  reports: readonly Pick<Row, "status">[],
  view: IncidentsView,
  chosen: StatusChoice,
): string | null {
  if (reports.length === 0) return null
  if (chosen !== "all") {
    return `${reports.length < REPORTS_AT_ONCE ? "" : "The latest "}${counted(reports.length, view)}`
  }
  const onlySos = view.type === "sos"
  // An SOS that somebody has taken still goes on.
  const open = reports.filter(({ status }) => (onlySos ? status !== "resolved" : status === "open")).length
  return `${open || "None"} ${onlySos ? "still open" : "open"} in the latest ${reports.length}`
}

/**
 * Under the list: "Showing 3 reports of type flood.", or how many of the latest
 * 100 when there can be more. Otherwise nothing: the number stands above the list.
 */
export function showingText(shown: number, loaded: number, view: IncidentsView): string | null {
  if (shown === 0 || (loaded < REPORTS_AT_ONCE && (view.type === null || view.type === "sos"))) return null
  const latest = `the latest ${counted(REPORTS_AT_ONCE, view)}`
  const what =
    loaded < REPORTS_AT_ONCE ? counted(shown, view) : shown === loaded ? latest : `${shown} of ${latest}`
  // The type is asked from the server, so a chosen one brings the older reports of it.
  const older = view.type === null && loaded >= REPORTS_AT_ONCE ? " There may be more. Choose a type to see older ones." : ""
  return `Showing ${what}${view.type && view.type !== "sos" ? ` of type ${incidentTypeWord(view.type)}` : ""}.${older}`
}

export type NewStatus = UpdateIncidentBody["status"]

export interface StatusQuestion {
  title: string
  text: string | null
  button: string
  /** On the button while the answer is on its way. */
  busy: string
  done: string
}

/** What is asked before a report is closed ("resolved") or opened again ("reviewing"). */
export function statusQuestion(type: string, to: NewStatus): StatusQuestion {
  return to === "resolved"
    ? {
        title: "Close this report?",
        text: "It counts as resolved at once.",
        button: "Close the report",
        busy: "Closing…",
        done: "The report is closed",
      }
    : {
        title: "Open this report again?",
        text: type === "chat_report" ? "Messages that were kept for this report may already be deleted." : null,
        button: "Open again",
        busy: "Opening…",
        done: "The report is open again",
      }
}
