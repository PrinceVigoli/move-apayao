/**
 * What the Incidents page shows each role (owner ruling 2026-12-17, "Yes, own
 * town"). Pure, so the gating is tested. The server is the source of truth:
 * `GET /incidents` gives a municipal admin only SOS in their own town and any
 * other `type` filter an empty list, and `PATCH /incidents/:id` (resolve) is
 * provincial only. The page just doesn't offer what the server refuses.
 */
export interface IncidentsView {
  /** The type sent to the server: "sos" for a municipal admin, else the chosen filter or none. */
  type: string | null
  /** The type filter select is shown (not for a municipal admin: it is SOS history only). */
  showTypeFilter: boolean
  /** Status-change controls (Reviewing / Resolved) are shown for non-SOS rows. */
  canChangeStatus: boolean
  title: string
  description: string
  emptyText: string
}

/** The `?type=` of `/incidents?type=sos`, when it is a known type. */
export function incidentTypeFromSearch(search: string, known: readonly string[]): string | null {
  const value = new URLSearchParams(search).get("type")
  return value && known.includes(value) ? value : null
}

export function incidentsViewFor(
  role: string | null | undefined,
  /** The type filter the user chose (null: all). Ignored for a municipal admin. */
  chosenType: string | null,
): IncidentsView {
  if (role === "municipal_admin") {
    return {
      type: "sos",
      showTypeFilter: false,
      canChangeStatus: false,
      title: "SOS history",
      description: "Past and current SOS alerts from drivers registered in your municipality.",
      emptyText: "No SOS alerts from your municipality match the filter.",
    }
  }
  return {
    type: chosenType,
    showTypeFilter: true,
    canChangeStatus: true,
    title: "Incidents",
    description: "Track and resolve reports from drivers and passengers.",
    emptyText: "No incidents reported matching the filter.",
  }
}
