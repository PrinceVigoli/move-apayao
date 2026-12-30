import type { DriverApplication } from "@workspace/api-client-react"
import { Link } from "wouter"
import { driverDetailPath } from "@/lib/admin-access"
import { dayWords, sinceDay } from "@/lib/dates"
import type { ApprovalStatus } from "@/lib/driver-approval"
import { serviceClassLabel } from "@/lib/service-class"
import { ApprovalBadge } from "./driver-approval-dialog"
import { Initials } from "./initials"
import { Button } from "./ui/button"

interface RowProps {
  application: DriverApplication
  now: Date
  /** A window is open. */
  disabled: boolean
  onDecide: (application: DriverApplication, status: ApprovalStatus, opener: HTMLElement) => void
  /** Only for the province: a town sees only its own drivers and can't move them. */
  onTown?: (application: DriverApplication, opener: HTMLElement) => void
}

interface Decision {
  words: string
  status: ApprovalStatus
  /** What a screen reader hears in front of the name. */
  about: string
}
const DECISIONS: Readonly<Record<DriverApplication["approvalStatus"], readonly Decision[]>> = {
  pending: [
    { words: "Approve", status: "approved", about: "Approve" },
    { words: "Reject", status: "rejected", about: "Reject" },
  ],
  rejected: [{ words: "Approve", status: "approved", about: "Approve" }],
  revoked: [{ words: "Restore access", status: "approved", about: "Restore access for" }],
  approved: [{ words: "Revoke access", status: "revoked", about: "Revoke access for" }],
}

/** How long somebody has waited, or what was decided, when and why. */
function Standing({ application, now }: Pick<RowProps, "application" | "now">) {
  const { approvalStatus, createdAt, reviewedAt, reviewReason, isActive } = application
  return (
    <div className="space-y-1 break-words text-[13px] text-muted-foreground lg:w-56">
      {approvalStatus === "pending" ? (
        <p>{`Waiting since ${sinceDay(createdAt, now)}`}</p>
      ) : (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <ApprovalBadge status={approvalStatus} />
          {reviewedAt && <span>{dayWords(reviewedAt, now)}</span>}
        </div>
      )}
      {reviewReason && <p>{`Reason: ${reviewReason}`}</p>}
      {!isActive && (
        <p className="font-medium text-destructive-strong">
          {approvalStatus === "approved" ? "Inactive account" : "This account is inactive and cannot be approved."}
        </p>
      )}
    </div>
  )
}

/**
 * One line of the drawing. Its link can be pressed on the whole line, so the
 * buttons stand above it (`relative`). On a phone the parts stand under each other.
 */
export function DriverRow({ application, now, disabled, onDecide, onTown }: RowProps) {
  const { userId, fullName, serviceClass, plateNumber, municipality, approvalStatus, isActive } = application
  const who = fullName ?? "this applicant"
  return (
    <li className="relative flex gap-3 px-5 py-3 transition-colors hover:bg-surface-sunken md:px-6 lg:items-center lg:gap-4">
      <Initials name={fullName} />
      <div className="flex min-w-0 flex-1 flex-col gap-1 lg:flex-row lg:items-center lg:gap-4">
        <div className="min-w-0 break-words lg:flex-1">
          <Link
            href={driverDetailPath(userId)}
            className="rounded-sm text-sm font-bold underline decoration-border underline-offset-4 outline-none after:absolute after:inset-0 hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring"
          >
            {fullName ?? "Unnamed applicant"}
          </Link>
          <p className="text-[13px] text-muted-foreground">
            {`${serviceClassLabel(serviceClass)}, ${plateNumber || "no plate number"}`}
          </p>
        </div>
        {onTown && (
          <div className="text-[13px] lg:w-36">
            {municipality ?? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="relative h-11 sm:h-8"
                disabled={disabled}
                onClick={(event) => onTown(application, event.currentTarget)}
                aria-label={`Set the municipality of ${who}`}
              >
                Set municipality
              </Button>
            )}
          </div>
        )}
        <Standing application={application} now={now} />
        {/* Its own layer: a press between the two buttons does not open the driver. */}
        <div className="relative mt-2 flex flex-wrap gap-2 lg:mt-0 lg:min-w-44 lg:justify-end">
          {DECISIONS[approvalStatus].map(({ words, status, about }) => (
            <Button
              key={words}
              type="button"
              size="sm"
              // The loud colour is for what the office is asked for.
              variant={approvalStatus === "pending" && status === "approved" ? "default" : "outline"}
              className="h-11 sm:h-9"
              disabled={disabled || (status === "approved" && !isActive)}
              onClick={(event) => onDecide(application, status, event.currentTarget)}
              aria-label={`${about} ${who}`}
            >
              {words}
            </Button>
          ))}
        </div>
      </div>
    </li>
  )
}

/** The people who want to drive. Everything about one of them stands on the page behind the name. */
export function NewDrivers({
  applications,
  ...about
}: Omit<RowProps, "application"> & { applications: readonly DriverApplication[] }) {
  return (
    <ul className="divide-y">
      {applications.map((application) => (
        <DriverRow key={application.userId} application={application} {...about} />
      ))}
    </ul>
  )
}
