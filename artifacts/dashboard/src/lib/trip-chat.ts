/**
 * Pure helpers for the read-only admin trip chat transcript. The labels
 * mirror the server's quick-reply lists (api-server lib/chat.ts). Only
 * `createPhotoOpener` talks to the server.
 */
import { getAdminTripMessagePhoto } from "@workspace/api-client-react"

export const DRIVER_QUICK_REPLY_LABELS: Record<string, string> = {
  on_my_way: "I'm on my way",
  arrived: "I've arrived at the pickup",
  running_late: "Running about 5 minutes late",
  wait_at_road: "Please wait by the main road",
  cant_find_you: "I can't find you — where exactly are you?",
}

export const PASSENGER_QUICK_REPLY_LABELS: Record<string, string> = {
  coming_out: "I'm coming out now",
  at_pickup: "I'm at the pickup point",
  wait_2_min: "Please wait 2 minutes",
  where_are_you: "Where are you?",
  share_location: "Shared a location",
}

export type ChatRole = "passenger" | "driver"

export const ROLE_LABEL: Record<ChatRole, string> = {
  passenger: "Passenger",
  driver: "Driver",
}

export const ERASE_PENDING_NOTE =
  "Account deleted — retained as evidence until the report is closed"

export const DELETED_LABEL = "message deleted"
export const REMATCH_DIVIDER_LABEL = "New driver assigned"

/** The label for a quick-reply code, scoped to the sender; falls back to the stored body, then the code. */
export function quickReplyLabel(role: ChatRole, code: string | null, body: string | null): string {
  if (code) {
    const list = role === "driver" ? DRIVER_QUICK_REPLY_LABELS : PASSENGER_QUICK_REPLY_LABELS
    if (Object.hasOwn(list, code)) return list[code]!
  }
  return body ?? code ?? "Quick reply"
}

const MANILA_TIME = new Intl.DateTimeFormat("en-PH", {
  timeZone: "Asia/Manila",
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
})

/** A message time on the Manila clock, whatever the browser's own zone. */
export function formatChatTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return "—"
  return `${MANILA_TIME.format(d)} (Manila)`
}

export function formatCoordinates(lat: number, lon: number): string {
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`
}

export function mapLink(lat: number, lon: number): string {
  return `https://www.google.com/maps?q=${lat},${lon}`
}

export type ChatMessageLike = {
  id: number
  driverId: string
  senderRole: ChatRole
  kind: "text" | "quick_reply" | "location" | "deleted"
  body: string | null
  quickReplyCode: string | null
  lat: number | null
  lon: number | null
  /** Set for a photo; missing from a server that has no chat photos. */
  photo?: { width: number; height: number } | null
  createdAt: string
  reportIncidentIds: number[]
  erasePending: boolean
}

export type MessageContent =
  | { type: "photo"; width: number; height: number }
  | { type: "text"; text: string }
  | { type: "quick_reply"; text: string; label: string | null }
  | { type: "location"; coordinates: string; href: string }
  | { type: "deleted"; text: string }
  | { type: "unavailable"; text: string }

/**
 * What to show for one message. A message pending erasure still has its
 * content (kept as evidence) and is shown as such; the caller adds the note.
 */
export function describeMessage(m: ChatMessageLike): MessageContent {
  // Before `kind`: a photo is stored as a text message with words for older apps.
  if (m.photo) return { type: "photo", width: m.photo.width, height: m.photo.height }
  switch (m.kind) {
    case "deleted":
      return { type: "deleted", text: DELETED_LABEL }
    case "text":
      return { type: "text", text: m.body ?? "" }
    case "quick_reply":
    {
      // The stored body is what the sender actually sent; the label is only a cross-check.
      const list = m.senderRole === "driver" ? DRIVER_QUICK_REPLY_LABELS : PASSENGER_QUICK_REPLY_LABELS
      const known = m.quickReplyCode != null && Object.hasOwn(list, m.quickReplyCode)
      const label = known ? list[m.quickReplyCode!]! : null
      // An empty body counts as missing.
      const text = m.body || label || m.quickReplyCode || "Quick reply"
      return { type: "quick_reply", text, label: label !== null && label !== text ? label : null }
    }
    case "location":
      if (m.lat == null || m.lon == null) return { type: "unavailable", text: "Shared location (no coordinates)" }
      return { type: "location", coordinates: formatCoordinates(m.lat, m.lon), href: mapLink(m.lat, m.lon) }
    default:
      return { type: "unavailable", text: "Unsupported message" }
  }
}

export type TranscriptItem<M extends ChatMessageLike = ChatMessageLike> =
  | { type: "divider"; key: string; label: string }
  | { type: "message"; key: string; message: M }

/**
 * Messages in id order, with a divider wherever the assigned driver changes
 * (a rematch). The first message never gets a divider.
 */
export function buildTranscriptItems<M extends ChatMessageLike>(messages: M[]): TranscriptItem<M>[] {
  const sorted = [...messages].sort((a, b) => a.id - b.id)
  const items: TranscriptItem<M>[] = []
  let previousDriver: string | null = null
  for (const message of sorted) {
    if (previousDriver !== null && message.driverId !== previousDriver) {
      items.push({ type: "divider", key: `divider-${message.id}`, label: REMATCH_DIVIDER_LABEL })
    }
    previousDriver = message.driverId
    items.push({ type: "message", key: `message-${message.id}`, message })
  }
  return items
}

export type ChatErrorKind = "forbidden" | "not_found" | "error"

/** Which state the panel shows for a failed fetch. */
export function chatErrorKind(error: unknown): ChatErrorKind {
  const status =
    typeof error === "object" && error !== null && "status" in error
      ? (error as { status: unknown }).status
      : null
  if (status === 403) return "forbidden"
  if (status === 404) return "not_found"
  return "error"
}

export const CHAT_ERROR_TEXT: Record<ChatErrorKind, string> = {
  forbidden: "You are not permitted to read this trip's chat.",
  not_found: "This trip or its chat was not found.",
  error: "The chat transcript could not be loaded. Try again.",
}

/**
 * Query options that keep one dialog open to one audit row: nothing fetches
 * until the admin clicks, the cache is dropped on close, and no focus, mount,
 * reconnect, interval or retry refetch can run. Only Refresh fetches again.
 */
export function transcriptQueryOptions(clicked: boolean) {
  return {
    enabled: clicked,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: false,
    refetchInterval: false,
  } as const
}

export type PhotoState =
  | { type: "idle" }
  | { type: "loading" }
  | { type: "shown"; url: string }
  | { type: "error"; text: string }

export const PHOTO_ERROR_TEXT: Record<ChatErrorKind, string> = {
  forbidden: "You are not permitted to see this photo.",
  not_found: "This photo was removed.",
  error: "The photo could not be loaded. Try again.",
}
export const PHOTO_BROKEN_TEXT = "This photo is damaged and cannot be shown."

/**
 * Opens one photo. Every request writes an audit row
 * (`trip_chat.photo_viewed`), so `open` makes exactly one, and none while the
 * photo is loading or on screen. Nothing here loads, retries or refreshes by
 * itself. `close` lets go of the picture; it is never kept.
 */
export function createPhotoOpener(tripId: number, messageId: number, onState: (state: PhotoState) => void) {
  let state: PhotoState = { type: "idle" }
  let opening = 0
  const set = (next: PhotoState) => {
    state = next
    onState(next)
  }
  return {
    async open() {
      if (state.type === "loading" || state.type === "shown") return
      const mine = ++opening
      set({ type: "loading" })
      try {
        const picture: unknown = await getAdminTripMessagePhoto(tripId, messageId)
        if (mine !== opening) return
        if (!(picture instanceof Blob)) throw new Error("Not a picture")
        set({ type: "shown", url: URL.createObjectURL(picture) })
      } catch (error) {
        if (mine === opening) set({ type: "error", text: PHOTO_ERROR_TEXT[chatErrorKind(error)] })
      }
    },
    /** The browser cannot draw the picture. Not asked for again by itself. */
    broken() {
      if (state.type !== "shown") return
      URL.revokeObjectURL(state.url)
      set({ type: "error", text: PHOTO_BROKEN_TEXT })
    },
    close() {
      opening++
      if (state.type === "shown") URL.revokeObjectURL(state.url)
      state = { type: "idle" }
    },
  }
}
