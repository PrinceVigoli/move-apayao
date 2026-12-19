import { useEffect, useMemo, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  getGetAdminSosQueryKey,
  getGetAdminSosTrailQueryKey,
  getListActiveSosQueryKey,
  getListIncidentsQueryKey,
  useAcknowledgeSos,
  useUpdateIncident,
} from "@workspace/api-client-react"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { useToast } from "@/hooks/use-toast"
import { singleFlight } from "@/lib/driver-approval"
import { sosActionErrorCopy, sosActionSuccessCopy, type SosAction } from "@/lib/sos"

export interface SosActionRequest {
  id: number
  action: SosAction
  /** The SOS as the banner names it, e.g. "SOS: Juan · ABC 123 · 3 min ago". */
  label: string
}

/**
 * Confirm, then Acknowledge (`POST /admin/sos/:id/acknowledge`) or Resolve
 * (`PATCH /incidents/:id {status:"resolved"}`, provincial only: callers hide
 * Resolve from municipal admins). Single-flight: a double click sends one
 * request. Any outcome refetches the SOS views; a 409 means another admin or
 * the driver got there first, so the dialog closes with that explanation.
 */
export function SosActionDialog({ request, onClose }: { request: SosActionRequest | null; onClose: () => void }) {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const acknowledge = useAcknowledgeSos()
  const update = useUpdateIncident()
  const [errorText, setErrorText] = useState<string | null>(null)

  // Keep the last request while the close animation runs, so the copy never blanks.
  const [shown, setShown] = useState<SosActionRequest | null>(request)
  useEffect(() => {
    if (request) {
      setShown(request)
      setErrorText(null)
    }
  }, [request])

  const latest = useRef({ acknowledge: acknowledge.mutateAsync, update: update.mutateAsync, queryClient, toast, onClose })
  latest.current = { acknowledge: acknowledge.mutateAsync, update: update.mutateAsync, queryClient, toast, onClose }

  const send = useMemo(
    () =>
      singleFlight(async (req: SosActionRequest) => {
        const { acknowledge, update, queryClient, toast, onClose } = latest.current
        const refresh = () =>
          Promise.all([
            queryClient.invalidateQueries({ queryKey: getListActiveSosQueryKey() }),
            queryClient.invalidateQueries({ queryKey: getGetAdminSosQueryKey(req.id) }),
            queryClient.invalidateQueries({ queryKey: getGetAdminSosTrailQueryKey(req.id) }),
            queryClient.invalidateQueries({ queryKey: getListIncidentsQueryKey() }),
          ])
        let replay = false
        try {
          if (req.action === "acknowledge") {
            const result = await acknowledge({ id: req.id })
            replay = result.idempotentReplay === true
          } else {
            await update({ id: req.id, data: { status: "resolved" } })
          }
        } catch (error) {
          const copy = sosActionErrorCopy(error, req.action)
          toast({ title: copy.title, description: copy.description, variant: "destructive" })
          void refresh()
          const status = (error as { status?: unknown } | null)?.status
          if (status === 409 || status === 404) {
            // The SOS moved on without us: nothing left to confirm.
            onClose()
          } else {
            setErrorText(`${copy.title}. ${copy.description}`)
          }
          return
        }
        await refresh()
        const copy = sosActionSuccessCopy(req.action, replay)
        toast({ title: copy.title, description: copy.description })
        onClose()
      }),
    [],
  )

  const pending = acknowledge.isPending || update.isPending
  const action = shown?.action

  return (
    <AlertDialog
      open={request !== null}
      onOpenChange={(open) => {
        // Never dismiss mid-request: the answer (or its 409) must be seen.
        if (!open && !pending) onClose()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{action === "resolve" ? "Resolve this SOS?" : "Acknowledge this SOS?"}</AlertDialogTitle>
          <AlertDialogDescription>
            <span className="block font-medium text-foreground">{shown?.label}</span>
            <span className="mt-2 block">
              {action === "resolve"
                ? "Resolve only once the driver is safe or help has reached them. The SOS closes and the driver's app leaves the SOS screen."
                : "This tells the driver's app that the office is responding and stops the alert for other admins. Keep following up until the SOS is resolved."}
            </span>
          </AlertDialogDescription>
          {errorText && (
            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive-strong">
              {errorText}
            </p>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button
            variant={action === "resolve" ? "destructive" : "default"}
            disabled={pending || !shown}
            onClick={() => {
              if (shown) void send(shown)
            }}
          >
            {pending
              ? action === "resolve"
                ? "Resolving…"
                : "Acknowledging…"
              : action === "resolve"
                ? "Resolve SOS"
                : "Acknowledge"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
