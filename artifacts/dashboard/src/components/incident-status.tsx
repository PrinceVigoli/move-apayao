import { Link } from "wouter"
import type { IncidentReport } from "@workspace/api-client-react"
import { dateTime } from "@/lib/dates"
import { incidentTypeLabel, incidentTypeWord, statusQuestion, type NewStatus } from "@/lib/incidents-view"
import { sosDetailPath } from "@/lib/sos"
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

const CONTROL_CLASS = "ml-auto h-11 w-[120px] text-xs sm:h-9"

/** The id of the one control of a report, so that the focus finds its way back to it. */
export function reportControlId(id: number): string {
  return `report-${id}-control`
}

export interface ReportControlProps {
  report: IncidentReport
  /** Whether this account may change reports. */
  canChange: boolean
  saving: boolean
  onReview: () => void
  /** The change needs an answer to `statusQuestion` first. */
  onAsk: (to: NewStatus) => void
}

/** What can be done with one report. An SOS is closed on its own page, where it is asked how it ended. */
export function ReportControl({ report, canChange, saving, onReview, onAsk }: ReportControlProps) {
  if (report.type === "sos") {
    return (
      <Button asChild size="sm" variant="outline" className={CONTROL_CLASS}>
        <Link href={sosDetailPath(report.id)} aria-label={`Open SOS #${report.id}`}>
          Open SOS
        </Link>
      </Button>
    )
  }
  if (!canChange) return null
  const id = reportControlId(report.id)
  const name = `${incidentTypeWord(report.type)} #${report.id}`
  if (report.status === "resolved") {
    return (
      <Button
        id={id}
        type="button"
        size="sm"
        variant="outline"
        className={CONTROL_CLASS}
        aria-label={`Open again: ${name}`}
        onClick={() => onAsk("reviewing")}
      >
        Open again
      </Button>
    )
  }
  return (
    <Select
      value={report.status}
      onValueChange={(status) => (status === "resolved" ? onAsk(status) : onReview())}
      disabled={saving}
    >
      <SelectTrigger id={id} className={CONTROL_CLASS} aria-label={`Change status of ${name}`}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="open" disabled>Open</SelectItem>
        <SelectItem value="reviewing">Reviewing</SelectItem>
        <SelectItem value="resolved">Resolved</SelectItem>
      </SelectContent>
    </Select>
  )
}

export interface ReportQuestion {
  report: IncidentReport
  to: NewStatus
  /** Why the last try did not work. */
  error?: string
}

export interface ReportQuestionViewProps {
  question: ReportQuestion
  open: boolean
  pending: boolean
  onCancel: () => void
  onConfirm: () => void
  onCloseAutoFocus: (event: Event) => void
}

export function ReportQuestionView({ question, open, pending, onCancel, onConfirm, onCloseAutoFocus }: ReportQuestionViewProps) {
  const { report, to, error } = question
  const words = statusQuestion(report.type, to)
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        // Not while the answer is on its way: it must be seen.
        if (!next && !pending) onCancel()
      }}
    >
      <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{words.title}</AlertDialogTitle>
          <AlertDialogDescription>
            <span className="block font-medium text-foreground">
              {`${incidentTypeLabel(report.type)} #${report.id} · ${dateTime(report.createdAt)}`}
            </span>
            {words.text && <span className="mt-2 block">{words.text}</span>}
          </AlertDialogDescription>
          {error && (
            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive-strong">
              {error}
            </p>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending} className="h-11 sm:h-10">
            Cancel
          </AlertDialogCancel>
          <Button type="button" disabled={pending} onClick={onConfirm} className="h-11 sm:h-10">
            {pending ? words.busy : words.button}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
