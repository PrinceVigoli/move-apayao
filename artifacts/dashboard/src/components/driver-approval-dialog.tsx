import { useEffect, useMemo, useRef, useState, type RefObject } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  getGetAdminDriverQueryKey,
  getListDriverApplicationsQueryKey,
  updateDriverApproval,
  useUpdateDriverApproval,
  type DriverApprovalResponse,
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
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { useToast } from "@/hooks/use-toast"
import { useAuth } from "@/lib/auth-context"
import { isProvincialAdmin } from "@/lib/admin-access"
import {
  MIN_REASON_LENGTH,
  approvalErrorCopy,
  approvalReasonValid,
  singleFlight,
  type ApprovalStatus,
} from "@/lib/driver-approval"
import { showDriverChange } from "@/lib/driver-lists"
import { givesUp } from "@/lib/request-error"

export interface ApprovalTarget {
  userId: string
  fullName?: string | null
  approvalStatus: "pending" | "approved" | "rejected" | "revoked"
}

export interface ApprovalRequest {
  target: ApprovalTarget
  status: ApprovalStatus
}

/**
 * The confirm step for approve, reject, revoke and restore (Part 14). Used by
 * the Drivers page and the driver detail page, for both admin roles.
 *
 * - Single-flight: the confirm button sends at most one request; a second
 *   click while it runs is ignored, and the dialog stays open (and can't be
 *   dismissed) until the server answers.
 * - A 409 (active trip, open walk-up or e-jeep run) shows clear copy and
 *   keeps the driver's access unchanged.
 * - Focus returns to the button that opened it, as in the trip-chat panel.
 */
export function DriverApprovalDialog({
  request,
  onClose,
  returnFocusRef,
}: {
  request: ApprovalRequest | null
  onClose: () => void
  /** The button that opened the dialog; focused again on close if it still exists. */
  returnFocusRef?: RefObject<HTMLElement | null>
}) {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const { user } = useAuth()
  const provincial = isProvincialAdmin(user?.role)
  const [reason, setReason] = useState("")
  const [errorText, setErrorText] = useState<string | null>(null)
  const mutation = useUpdateDriverApproval({
    mutation: { mutationFn: givesUp(({ id, data }, options) => updateDriverApproval(id, data, options)) },
  })
  const { mutateAsync } = mutation

  // Keep the last request while the close animation runs, so the copy never blanks.
  const [shown, setShown] = useState<ApprovalRequest | null>(request)
  useEffect(() => {
    if (request) {
      setShown(request)
      setReason("")
      setErrorText(null)
    }
  }, [request])

  // The guard is created once per dialog, so a re-render mid-request can't
  // reset it; the latest callbacks are read through a ref.
  const latest = useRef({ mutateAsync, provincial, queryClient, toast, onClose })
  latest.current = { mutateAsync, provincial, queryClient, toast, onClose }
  const send = useMemo(
    () =>
      singleFlight(async (req: ApprovalRequest, reasonText: string) => {
        const { mutateAsync, provincial, queryClient, toast, onClose } = latest.current
        const { target, status } = req
        let answer: DriverApprovalResponse
        try {
          answer = await mutateAsync({
            id: target.userId,
            data: { status, reason: status === "approved" ? undefined : reasonText.trim() },
          })
        } catch (error) {
          const copy = approvalErrorCopy(error, { provincial })
          setErrorText(`${copy.title}. ${copy.description}`)
          toast({ title: copy.title, description: copy.description, variant: "destructive" })
          // A 404 or 409 means our view is stale; refresh it.
          void queryClient.invalidateQueries({ queryKey: getListDriverApplicationsQueryKey() })
          void queryClient.invalidateQueries({ queryKey: getGetAdminDriverQueryKey(target.userId) })
          return
        }
        const { approvalStatus, reviewReason, reviewedAt } = answer.profile
        showDriverChange(queryClient, target.userId, { approvalStatus, reviewReason, reviewedAt })
        toast({
          title:
            status === "approved"
              ? "Driver access granted"
              : status === "revoked"
                ? "Driver access revoked"
                : "Application rejected",
          description:
            status === "approved"
              ? "The applicant can now sign in as a driver."
              : "The audit logs show who did this and why.",
        })
        onClose()
        // Nobody waits for these: on a slow line the window would stay open
        // with its button back, as if nothing had been saved.
        void queryClient.invalidateQueries({ queryKey: getListDriverApplicationsQueryKey() })
        void queryClient.invalidateQueries({ queryKey: ["admin-drivers-live"] })
        void queryClient.invalidateQueries({ queryKey: getGetAdminDriverQueryKey(target.userId) })
        void queryClient.invalidateQueries({ queryKey: ["audit-logs"] })
      }),
    [],
  )

  const pending = mutation.isPending
  const status = shown?.status
  const restoring = status === "approved" && shown?.target.approvalStatus === "revoked"
  const name = shown?.target.fullName
  const reasonOk = status ? approvalReasonValid(status, reason) : false

  return (
    <AlertDialog
      open={request !== null}
      onOpenChange={(open) => {
        // Never dismiss mid-request: the answer (or its 409) must be seen.
        if (!open && !pending) onClose()
      }}
    >
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          const target = returnFocusRef?.current
          if (target && target.isConnected) {
            event.preventDefault()
            target.focus()
          }
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>
            {status === "approved"
              ? restoring
                ? "Restore driver access?"
                : "Approve this driver?"
              : status === "revoked"
                ? "Revoke driver access?"
                : "Reject this application?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {status === "approved"
              ? `${name ?? "This applicant"} can then work as a driver. They must sign in again.`
              : status === "revoked"
                ? `${name ?? "This driver"} can't work as a driver any more and is signed out at once. You can't do this while the driver is on a trip, a walk-up trip or an e-jeep run.`
                : `${name ?? "This applicant"} will not become a driver.`}
          </AlertDialogDescription>
          {status && status !== "approved" && (
            <div className="space-y-2 pt-2">
              <Label htmlFor="review-reason">
                {status === "revoked" ? "Why do you revoke the access?" : "Why do you reject the application?"}
              </Label>
              <Textarea
                id="review-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value.slice(0, 500))}
                placeholder="Write a clear reason. It is kept in the audit logs."
                className="min-h-24 resize-none"
                aria-describedby="review-reason-help"
                disabled={pending}
                autoFocus
              />
              <div id="review-reason-help" className="flex justify-between text-xs text-muted-foreground">
                <span>At least {MIN_REASON_LENGTH} characters required</span>
                <span>{reason.length}/500</span>
              </div>
            </div>
          )}
          {errorText && (
            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm font-medium text-destructive-strong">
              {errorText}
            </p>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button
            onClick={() => {
              if (shown && reasonOk) void send(shown, reason)
            }}
            disabled={pending || !reasonOk}
            aria-busy={pending}
            className={
              status === "approved"
                ? undefined
                : "bg-destructive-strong text-white hover:bg-destructive-strong/90 dark:bg-destructive"
            }
          >
            {pending
              ? "Saving…"
              : status === "approved"
                ? restoring
                  ? "Restore access"
                  : "Approve driver"
                : status === "revoked"
                  ? "Revoke access"
                  : "Reject application"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
