import { Fragment, useEffect, useMemo, useRef, useState, type RefObject } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  getGetAdminDriverQueryKey,
  getListDriverApplicationsQueryKey,
  updateDriverApproval,
  useUpdateDriverApproval,
  type DriverApplication,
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
import { StatusBadge } from "@/components/status-badge"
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
import { phoneWords } from "@/lib/sos-words"
import { cn } from "@/lib/utils"
import { askWaitsAgain } from "@/lib/waits-query"

export interface ApprovalTarget {
  userId: string
  fullName?: string | null
  approvalStatus: "pending" | "approved" | "rejected" | "revoked"
}

/** What the office checks before it says yes. */
type DriverPapers = Pick<
  DriverApplication,
  "vehicleType" | "vehicleColor" | "capacity" | "plateNumber" | "licenseNumber" | "phone" | "municipality"
>

export interface ApprovalRequest {
  target: ApprovalTarget
  status: ApprovalStatus
  /** From a page that does not show them itself. */
  papers?: DriverPapers
}

export function Papers({ papers }: { papers: DriverPapers }) {
  const { vehicleColor, vehicleType, capacity, plateNumber, licenseNumber, phone, municipality } = papers
  const vehicle = [vehicleColor, vehicleType].filter(Boolean).join(" ")
  const kind = vehicle.charAt(0).toUpperCase() + vehicle.slice(1)
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg bg-surface-sunken p-3 text-left text-sm text-foreground">
      {[
        ["Vehicle", `${kind}, ${capacity} ${capacity === 1 ? "seat" : "seats"}`],
        ["Plate number", plateNumber],
        ["Licence number", licenseNumber],
        ["Phone", phone && phoneWords(phone)],
        ["Municipality", municipality],
      ].map(([label, value]) => (
        <Fragment key={label}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd className={cn("min-w-0 break-words font-medium", !value && "text-destructive-strong")}>
            {value || "Not provided"}
          </dd>
        </Fragment>
      ))}
    </dl>
  )
}

/** What the office reads instead of "Pending review": it is the one that has to decide. */
export const WAITING_FOR_YES = "Waiting for your yes"

/** Where a driver stands with this decision, in the list of new drivers and on the driver's own page. */
export function ApprovalBadge({ status }: { status: ApprovalTarget["approvalStatus"] }) {
  return <StatusBadge domain="application" status={status} label={status === "pending" ? WAITING_FOR_YES : undefined} />
}

/**
 * The confirm step for approve, reject, revoke and restore (Part 14). Used by
 * the tab New drivers and the driver's own page, for both admin roles.
 *
 * - Single-flight: the confirm button sends at most one request; a second
 *   click while it runs is ignored, and the dialog stays open (and can't be
 *   dismissed) until the server answers.
 * - A 409 (active trip, open walk-up or e-jeep run) shows clear copy and
 *   keeps the driver's access unchanged.
 * - Focus returns to the button that opened it, as in the trip-chat panel, or
 *   to the page when that button is gone together with its row.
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
          askWaitsAgain(queryClient)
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
              : "The driver gets your reason by email and reads it in the app.",
        })
        onClose()
        // Nobody waits for these: on a slow line the window would stay open
        // with its button back, as if nothing had been saved.
        void queryClient.invalidateQueries({ queryKey: getListDriverApplicationsQueryKey() })
        void queryClient.invalidateQueries({ queryKey: ["admin-drivers-live"] })
        void queryClient.invalidateQueries({ queryKey: getGetAdminDriverQueryKey(target.userId) })
        void queryClient.invalidateQueries({ queryKey: ["audit-logs"] })
        askWaitsAgain(queryClient)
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
          event.preventDefault()
          const target = returnFocusRef?.current
          if (target?.isConnected) target.focus()
          else document.getElementById("main-content")?.focus({ preventScroll: true })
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
          {/* The papers too: a screen reader reads the description when the window opens. */}
          <AlertDialogDescription asChild>
            <div className="space-y-2">
              <p>
                {status === "approved"
                  ? `${name ?? "This applicant"} can then work as a driver. They must sign in again.`
                  : status === "revoked"
                    ? `${name ?? "This driver"} can't work as a driver any more and is signed out at once. You can't do this while the driver is on a ride or an e-jeep trip.`
                    : `${name ?? "This applicant"} will not become a driver.`}
              </p>
              {status !== "revoked" && shown?.papers && <Papers papers={shown.papers} />}
            </div>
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
                placeholder="Write a clear reason. The driver gets it by email and reads it in the app."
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
