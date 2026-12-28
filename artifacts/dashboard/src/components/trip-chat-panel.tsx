import type React from "react"
import { useEffect, useRef, useState } from "react"
import { useGetAdminTripChat, getGetAdminTripChatQueryKey } from "@workspace/api-client-react"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import { EmptyState, ErrorState } from "@/components/query-state"
import { AlertTriangle, Image, Loader2, MapPin, MessageSquare, RefreshCw } from "lucide-react"
import { dateTime } from "@/lib/dates"
import {
  CHAT_ERROR_TEXT,
  ERASE_PENDING_NOTE,
  ROLE_LABEL,
  buildTranscriptItems,
  chatErrorKind,
  createPhotoOpener,
  describeMessage,
  transcriptQueryOptions,
  type PhotoState,
} from "@/lib/trip-chat"

interface ChatPhotoProps {
  tripId: number
  messageId: number
  /** "Passenger" or "Driver", for the button's and the picture's names. */
  sender: string
  width: number
  height: number
}

/**
 * One photo in the transcript. Each time a photo is read the server logs who
 * looked, so it is asked for only by a click, once, and dropped on close.
 */
export function ChatPhoto(props: ChatPhotoProps) {
  const { tripId, messageId } = props
  const [state, setState] = useState<PhotoState>({ type: "idle" })
  const [opener] = useState(() => createPhotoOpener(tripId, messageId, setState))
  useEffect(() => () => opener.close(), [opener])

  // The pressed button is off or gone by now, which sends focus to the page or
  // to the top of the dialog. Bring it back, unless the admin moved on.
  const boxRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (state.type !== "shown" && state.type !== "error") return
    const active = document.activeElement
    if (!active || active === document.body || active.getAttribute("role") === "dialog") boxRef.current?.focus()
  }, [state.type])

  return (
    <div ref={boxRef} tabIndex={-1} className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <ChatPhotoView {...props} state={state} onOpen={() => void opener.open()} onBroken={() => opener.broken()} />
    </div>
  )
}

/** The photo as drawn. No hooks, so tests can press its button without a browser. */
export function ChatPhotoView({
  sender,
  width,
  height,
  state,
  onOpen,
  onBroken,
}: ChatPhotoProps & { state: PhotoState; onOpen: () => void; onBroken: () => void }) {
  if (state.type === "shown") {
    return (
      <img
        src={state.url}
        width={width}
        height={height}
        alt={`Photo from the ${sender.toLowerCase()}`}
        onError={onBroken}
        className="h-auto max-h-[50vh] w-auto max-w-full rounded-md border object-contain"
      />
    )
  }
  const loading = state.type === "loading"
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Button type="button" variant="outline" size="sm" className="gap-2" disabled={loading} onClick={onOpen}>
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Image className="h-4 w-4" aria-hidden="true" />
          )}
          View photo<span className="sr-only"> from the {sender.toLowerCase()}</span>
        </Button>
        <span className="text-xs text-muted-foreground">Opening a photo is logged.</span>
      </div>
      {state.type === "error" ? (
        <p role="alert" className="text-xs font-medium text-destructive-strong">
          {state.text}
        </p>
      ) : null}
    </div>
  )
}

/**
 * Read-only transcript of one trip's chat. Every fetch writes an audit row
 * (`trip_chat.viewed`) on the server, so nothing here fetches until the admin
 * clicks "View chat transcript", and the query is never refetched on focus,
 * mount, reconnect or a timer. Only the Refresh button fetches again.
 */
function TranscriptBody({ tripId }: { tripId: number }) {
  const [requested, setRequested] = useState(false)
  const { data, error, isLoading, isFetching, refetch } = useGetAdminTripChat(tripId, {
    query: {
      queryKey: getGetAdminTripChatQueryKey(tripId),
      ...transcriptQueryOptions(requested),
    },
  })

  if (!requested) {
    return (
      <div className="space-y-3 rounded-md border bg-surface-sunken p-4">
        <p className="text-sm text-muted-foreground">
          Opening the transcript is logged. MOVE Apayao records that you viewed this trip's chat (who and when, not the
          messages). You cannot send messages from here.
        </p>
        <Button onClick={() => setRequested(true)}>
          <MessageSquare className="mr-2 h-4 w-4" aria-hidden="true" />
          View chat transcript
        </Button>
      </div>
    )
  }

  if (isLoading) {
    return (
      <div className="space-y-3" role="status" aria-live="polite" aria-label="Loading chat transcript">
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-10 w-1/2 ml-auto" />
        <Skeleton className="h-10 w-3/5" />
      </div>
    )
  }

  if (error && !data) {
    const kind = chatErrorKind(error)
    return (
      <ErrorState
        compact
        title="Transcript not shown"
        message={CHAT_ERROR_TEXT[kind]}
        onRetry={kind === "error" ? () => refetch() : undefined}
        retrying={isFetching}
      />
    )
  }

  if (!data) return null

  const items = buildTranscriptItems(data.messages)

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          This view is logged. Refreshing logs another view.
        </p>
        <Button variant="outline" size="sm" onClick={() => void refetch()} disabled={isFetching}>
          <RefreshCw className={`mr-2 h-4 w-4 ${isFetching ? "animate-spin" : ""}`} aria-hidden="true" />
          Refresh transcript
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-sm font-medium text-destructive-strong">
          {CHAT_ERROR_TEXT[chatErrorKind(error)]} Showing the last loaded transcript.
        </p>
      ) : null}
      {items.length === 0 ? (
        <EmptyState compact icon={MessageSquare} title="No chat messages on this trip" className="rounded-md border" />
      ) : (
        <ol tabIndex={0} aria-label={`Chat transcript for trip ${tripId}`} className="max-h-[55vh] space-y-2 overflow-y-auto pr-1">
          {items.map((item) => {
            if (item.type === "divider") {
              return (
                <li
                  key={item.key}
                  className="flex items-center gap-2 py-1 text-xs font-medium text-muted-foreground"
                >
                  <span className="h-px flex-1 bg-border" aria-hidden="true" />
                  <span>{item.label}</span>
                  <span className="h-px flex-1 bg-border" aria-hidden="true" />
                </li>
              )
            }
            const m = item.message
            const content = describeMessage(m)
            const reported = m.reportIncidentIds.length > 0
            return (
              <li
                key={item.key}
                className={`rounded-md border p-3 text-sm ${
                  reported ? "border-destructive bg-destructive/5" : m.senderRole === "driver" ? "bg-muted/40" : ""
                }`}
              >
                <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span className="font-semibold text-foreground">{ROLE_LABEL[m.senderRole]}</span>
                  <time dateTime={m.createdAt}>{dateTime(m.createdAt)}</time>
                  {reported ? (
                    <Badge variant="danger" className="gap-1">
                      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                      Reported (incident {m.reportIncidentIds.map((id) => `#${id}`).join(", ")})
                    </Badge>
                  ) : null}
                </div>
                {content.type === "photo" ? (
                  <ChatPhoto
                    tripId={tripId}
                    messageId={m.id}
                    sender={ROLE_LABEL[m.senderRole]}
                    width={content.width}
                    height={content.height}
                  />
                ) : content.type === "text" ? (
                  <p className="whitespace-pre-wrap break-words">{content.text}</p>
                ) : content.type === "quick_reply" ? (
                  <p>
                    <Badge variant="neutral" className="mr-2">Quick reply</Badge>
                    {content.text}
                    {content.label ? (
                      <span className="ml-2 text-xs text-muted-foreground">(standard: {content.label})</span>
                    ) : null}
                  </p>
                ) : content.type === "location" ? (
                  <p className="flex items-center gap-1.5">
                    <MapPin className="h-4 w-4" aria-hidden="true" />
                    <span className="font-mono">{content.coordinates}</span>
                    <a
                      href={content.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium text-primary-strong underline underline-offset-2"
                    >
                      Open map<span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  </p>
                ) : (
                  <p className="italic text-muted-foreground">{content.text}</p>
                )}
                {m.erasePending ? (
                  <p className="mt-1.5 text-xs font-medium text-warning">{ERASE_PENDING_NOTE}</p>
                ) : null}
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}

export function TripChatDialog({
  tripId,
  open,
  onOpenChange,
  returnFocusRef,
}: {
  tripId: number | null
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The Chat button that opened the dialog; focused again on close. */
  returnFocusRef?: React.RefObject<HTMLElement | null>
}) {
  // Keep the last id while the close animation runs, so the title never reads "Trip #null".
  const [lastId, setLastId] = useState<number | null>(tripId)
  useEffect(() => {
    if (tripId !== null) setLastId(tripId)
  }, [tripId])
  const shownId = tripId ?? lastId
  return (
    <Dialog open={open && tripId !== null} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-2xl"
        onCloseAutoFocus={(event) => {
          // There is no DialogTrigger, so Radix has nowhere to return focus.
          const target = returnFocusRef?.current
          if (target) {
            event.preventDefault()
            target.focus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>Trip #{shownId} chat transcript</DialogTitle>
          <DialogDescription>Read-only. Times are shown in Manila time.</DialogDescription>
        </DialogHeader>
        {/* Mounted only while open, so a reopen always starts at the click gate. */}
        {open && shownId !== null ? <TranscriptBody key={shownId} tripId={shownId} /> : null}
      </DialogContent>
    </Dialog>
  )
}
