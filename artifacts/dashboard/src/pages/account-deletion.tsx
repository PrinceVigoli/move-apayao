import { useState } from "react"
import {
  useListAccountDeletionRequests,
  useReviewAccountDeletionRequest,
  type AccountDeletionAdminItem,
} from "@workspace/api-client-react"
import { AlertTriangle, ChevronLeft, ChevronRight, Loader2, RefreshCw, UserX } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { PageHeader } from "@/components/page-header"
import { SectionCard } from "@/components/section-card"
import { FilterChips } from "@/components/filter-chips"
import { StatusBadge, ToneBadge } from "@/components/status-badge"
import { EmptyState, ErrorState, LoadingState, NotUpToDate } from "@/components/query-state"
import { navIcon } from "@/components/nav-icons"
import { useToast } from "@/hooks/use-toast"
import { dateTime, day } from "@/lib/dates"
import { loadState } from "@/lib/load-state"
import { failedTitle, maybeSaved, requestErrorText } from "@/lib/request-error"

type RequestStatus = "pending" | "reviewing" | "completed"

const PAGE_SIZE = 50
/** The server takes no shorter one. */
const REASON_MIN_LETTERS = 20

type Action = "review" | "complete"

/** What did not work, for whose request and after which button. `unsure`: no answer came, so it may be done. */
interface Problem {
  item: AccountDeletionAdminItem
  action: Action
  title: string
  message: string
  unsure?: boolean
}

const STATUS_OPTIONS: ReadonlyArray<{ value: RequestStatus; label: string }> = [
  { value: "pending", label: "Pending" },
  { value: "reviewing", label: "Reviewing" },
  { value: "completed", label: "Completed" },
]

const ROLE_LABEL: Record<string, string> = {
  passenger: "Passenger",
  driver: "Driver",
  driver_applicant: "Driver, not approved yet",
}

const EMPTY_TEXT: Record<RequestStatus, string> = {
  pending: "No pending requests. New requests from the apps and the website appear here.",
  reviewing: "No requests are being reviewed.",
  completed: "No completed requests on this page.",
}

export default function AccountDeletion() {
  const [status, setStatus] = useState<RequestStatus>("pending")
  const [offset, setOffset] = useState(0)
  const query = useListAccountDeletionRequests({ status, limit: PAGE_SIZE, offset })
  const mutation = useReviewAccountDeletionRequest()
  const [selected, setSelected] = useState<AccountDeletionAdminItem | null>(null)
  const [reason, setReason] = useState("")
  const [until, setUntil] = useState("")
  const [confirmed, setConfirmed] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  const { toast } = useToast()
  const isDeleting = mutation.isPending && mutation.variables?.data.action === "complete"

  /** Opens the request of one person with nothing typed, or closes the open one. */
  function open(item: AccountDeletionAdminItem | null) {
    setSelected(item)
    setReason("")
    setUntil("")
    setConfirmed(false)
    setProblem(null)
  }

  function act(item: AccountDeletionAdminItem, action: Action) {
    if (action === "complete" && !confirmed) return
    const no = `The request of ${item.name} could not be updated`
    const why = reason.trim()
    if (action === "complete" && why && why.length < REASON_MIN_LETTERS) {
      setProblem({ item, action, title: no, message: `Write the legal reason in at least ${REASON_MIN_LETTERS} letters.` })
      return
    }
    setProblem(null)
    mutation.mutate(
      {
        id: item.reference,
        data: {
          action,
          ...(action === "complete"
            ? {
                confirmDeletion: true,
                ...(why ? { retentionReason: why } : {}),
                ...(until ? { retentionUntil: new Date(until + "T23:59:59+08:00").toISOString() } : {}),
              }
            : {}),
        },
      },
      {
        onSuccess: ({ request }) => {
          if (selected?.reference === item.reference) open(null)
          // Not what was asked for but what is true: somebody else can have been faster.
          const done = request.status === "completed"
          toast({
            title: done ? "Personal data deleted" : "Marked as reviewing",
            description: `The request of ${item.name} stands under ${done ? "“Completed” now, without the name" : "“Reviewing” now"}.`,
          })
        },
        onError: (error) =>
          setProblem({
            item,
            action,
            title: failedTitle(error, no, `the request of ${item.name} was updated`),
            message: requestErrorText(error),
            unsure: maybeSaved(error),
          }),
        // Also after an error: a change without an answer may be done.
        onSettled: () => void query.refetch(),
      },
    )
  }

  function changeStatus(value: RequestStatus) {
    setStatus(value)
    turnTo(0)
  }

  function turnTo(first: number) {
    setOffset(first)
    open(null)
  }

  const requests = query.data?.requests ?? []
  const state = loadState(query)
  const page = Math.floor(offset / PAGE_SIZE) + 1
  /** Right at the button that was pressed: the list is long, and no other person's button may be near. */
  const problemAt = (item: AccountDeletionAdminItem, action: Action) =>
    problem?.item.reference === item.reference && problem.action === action && <ErrorState compact title={problem.title} message={problem.message} />
  const place = problem && requests.find((item) => item.reference === problem.item.reference)
  /** Somebody looks at another list since, or the request has left this one: then it stands above the list. */
  const isElsewhere = problem && !(place && (problem.action === "review" || selected?.reference === place.reference))
  /** A deleted account has no name any more, but every request keeps its reference. */
  function whereToLook({ item, message, unsure }: Problem) {
    if (state !== "ready" || (place && !unsure)) return message
    const others = STATUS_OPTIONS.filter((option) => option.value !== status).map((option) => `“${option.label}”`).join(" or ")
    const hasMorePages = offset > 0 || requests.length === PAGE_SIZE
    const look = place
      ? `Look for the reference ${item.reference} in this list.`
      : hasMorePages
        ? `It is not on this page. Look for the reference ${item.reference} on the other pages, or under ${others}.`
        : `It is not in this list. Look for the reference ${item.reference} under ${others}.`
    return unsure ? look : `${message} ${look}`
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Account deletion"
        icon={navIcon("/account-deletion")}
        description="Requests from the apps and the website to delete an account. Each person confirmed it with their password. Finish a request within 30 days: that is what we promise."
        meta={[`${PAGE_SIZE} requests per page`]}
        actions={
          <Button variant="outline" onClick={() => query.refetch()} disabled={query.isFetching}>
            <RefreshCw
              className={`mr-2 h-4 w-4 ${query.isFetching ? "motion-safe:animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh
          </Button>
        }
      />

      <SectionCard
        title="Requests"
        description="Mark a request as reviewing while you check it. Then delete the account for good."
        toolbar={
          <FilterChips<RequestStatus>
            label="Request status"
            value={status}
            onValueChange={changeStatus}
            options={STATUS_OPTIONS}
          />
        }
        footer={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>
              Page {page}
              {query.data
                ? ` · ${requests.length} ${requests.length === 1 ? "request" : "requests"} on this page`
                : ""}
            </span>
            <nav aria-label="Request pages" className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={offset === 0 || state === "loading"}
                onClick={() => turnTo(Math.max(0, offset - PAGE_SIZE))}
              >
                <ChevronLeft className="mr-1 h-4 w-4" aria-hidden="true" />
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={requests.length < PAGE_SIZE}
                onClick={() => turnTo(offset + PAGE_SIZE)}
              >
                Next
                <ChevronRight className="ml-1 h-4 w-4" aria-hidden="true" />
              </Button>
            </nav>
          </div>
        }
      >
        <div className="space-y-4">
          {isElsewhere && <ErrorState compact title={problem.title} message={whereToLook(problem)} />}
          <NotUpToDate query={query} />
          {state === "loading" ? (
            <LoadingState label="Loading account deletion requests" rows={3} />
          ) : state === "failed" ? (
            <ErrorState
              title="Account deletion requests could not be loaded"
              message="An empty list here does not mean that there are no requests. Check your connection and try again."
              onRetry={() => query.refetch()}
              retrying={query.isFetching}
            />
          ) : requests.length === 0 ? (
            <EmptyState compact icon={UserX} title="No requests in this view" description={EMPTY_TEXT[status]} />
          ) : (
            <ul className="space-y-4">
              {requests.map((item) => {
                const due = new Date(new Date(item.requestedAt).getTime() + 30 * 86400_000)
                const overdue = item.status !== "completed" && due.getTime() < Date.now()
                const isOpen = selected?.reference === item.reference
                const headingId = `deletion-${item.reference}`
                return (
                  <li key={item.reference}>
                    <section
                      aria-labelledby={headingId}
                      className="space-y-3 rounded-xl border border-card-border bg-card p-4 md:p-5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 space-y-0.5">
                          <h3 id={headingId} className="font-semibold leading-tight">
                            {item.name ?? "Deleted account"}
                            <span className="font-normal text-muted-foreground"> · {ROLE_LABEL[item.role] ?? item.role}</span>
                          </h3>
                          {item.email && <p className="break-all text-sm text-muted-foreground">{item.email}</p>}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {overdue && (
                            <ToneBadge tone="danger" icon={AlertTriangle}>
                              Overdue
                            </ToneBadge>
                          )}
                          <StatusBadge domain="accountDeletion" status={item.status} />
                        </div>
                      </div>

                      <dl className="grid gap-x-6 gap-y-2 rounded-lg border bg-surface-sunken p-3 text-sm sm:grid-cols-3">
                        <div className="min-w-0">
                          <dt className="text-xs font-medium text-muted-foreground">Reference</dt>
                          <dd className="break-all font-mono text-xs">{item.reference}</dd>
                        </div>
                        <div>
                          <dt className="text-xs font-medium text-muted-foreground">Received</dt>
                          <dd className="tabular-nums">{dateTime(item.requestedAt)}</dd>
                        </div>
                        <div>
                          <dt className="text-xs font-medium text-muted-foreground">Finish by</dt>
                          <dd className={overdue ? "font-semibold tabular-nums text-destructive-strong" : "tabular-nums"}>
                            {day(due)}
                          </dd>
                        </div>
                      </dl>

                      {overdue && (
                        <p className="text-sm font-semibold text-destructive-strong">
                          This request is overdue. Contact the person and solve what is holding it up.
                        </p>
                      )}

                      {item.retentionReason && (
                        <div className="space-y-1 rounded-lg border p-3 text-sm">
                          <p>
                            <span className="font-medium">Records we keep:</span> {item.retentionReason}
                          </p>
                          <p>
                            <span className="font-medium">Keep until:</span>{" "}
                            <span className="tabular-nums">{day(item.retentionUntil)}</span>
                          </p>
                          {Date.parse(item.retentionUntil!) < Date.now() && (
                            <p className="font-semibold text-destructive-strong">
                              This date has passed. Delete these records, or take the personal details out of them, the way
                              it was written down. Check first if there is still a legal reason to keep them.
                            </p>
                          )}
                        </div>
                      )}

                      {item.status !== "completed" && (
                        <div className="flex flex-wrap gap-2">
                          <Button disabled={mutation.isPending} variant="outline" onClick={() => act(item, "review")}>
                            Mark as reviewing
                          </Button>
                          <Button
                            disabled={mutation.isPending}
                            variant="destructive"
                            aria-expanded={isOpen}
                            // Opened again it would lose what is typed in it.
                            onClick={() => isOpen || open(item)}
                          >
                            Review permanent deletion
                          </Button>
                        </div>
                      )}
                      {problemAt(item, "review")}

                      {isOpen && (
                        <div className="space-y-4 border-t pt-4 text-sm">
                          <p>
                            First finish the open rides and seat bookings, the waiting top-ups and any money left in the
                            wallet. If the person drives an e-jeep, give that e-jeep service to another driver or switch it
                            off. The account can't be deleted before that.
                          </p>
                          <p>
                            This removes for good: the sign-in, the name, photo and contact details, the app feedback, the
                            places a driver's phone sent, and the comments on ratings. The person is signed out on every
                            phone and gets no more notifications. The records that we keep no longer say who the person was.
                          </p>
                          <div className="space-y-1.5">
                            <Label htmlFor={`${headingId}-reason`} className="leading-snug">
                              Which records we must keep, and the legal reason (needed when the person has rides or other
                              records here, or when backups must be kept)
                            </Label>
                            <Textarea
                              id={`${headingId}-reason`}
                              value={reason}
                              onChange={(e) => setReason(e.target.value)}
                              maxLength={1000}
                              aria-describedby={`${headingId}-reason-hint`}
                              placeholder="Write only which kinds of records we keep and why. No names, email addresses or passwords."
                            />
                            <p id={`${headingId}-reason-hint`} className="text-xs text-muted-foreground">
                              If you write a reason: at least {REASON_MIN_LETTERS} letters.
                            </p>
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor={`${headingId}-until`}>Keep until</Label>
                            <Input
                              id={`${headingId}-until`}
                              type="date"
                              className="w-full sm:w-56"
                              value={until}
                              onChange={(e) => setUntil(e.target.value)}
                            />
                          </div>
                          <p className="text-muted-foreground">
                            The person can read this reason and this date on their private receipt. Check how long backups
                            are kept, and if companies that work for us must delete data too. Do not say that the law sets
                            a time when it does not. On that date, delete these records yourself, or take the personal
                            details out of them: shared trip and money records are not deleted by themselves.
                          </p>
                          <label className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
                            <input
                              type="checkbox"
                              className="mt-0.5 h-4 w-4 shrink-0 accent-destructive"
                              checked={confirmed}
                              onChange={(e) => setConfirmed(e.target.checked)}
                            />
                            <span>
                              I checked this request. No ride, booking or money is open, and I wrote down what we must
                              keep and why. I approve that the personal data of this account is deleted for good.
                            </span>
                          </label>
                          {problemAt(item, "complete")}
                          <div className="flex flex-wrap gap-2">
                            <Button
                              variant="destructive"
                              disabled={!confirmed || mutation.isPending}
                              onClick={() => act(item, "complete")}
                            >
                              {isDeleting && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                              {isDeleting ? "Deleting…" : "Delete the personal data for good"}
                            </Button>
                            <Button variant="outline" disabled={mutation.isPending} onClick={() => open(null)}>
                              Close
                            </Button>
                          </div>
                        </div>
                      )}
                    </section>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </SectionCard>
    </div>
  )
}
