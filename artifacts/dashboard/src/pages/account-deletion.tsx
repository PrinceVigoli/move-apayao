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
import { EmptyState, ErrorState, LoadingState } from "@/components/query-state"
import { navIcon } from "@/components/nav-icons"

type RequestStatus = "pending" | "reviewing" | "completed"

const PAGE_SIZE = 50

const STATUS_OPTIONS: ReadonlyArray<{ value: RequestStatus; label: string }> = [
  { value: "pending", label: "Pending" },
  { value: "reviewing", label: "Reviewing" },
  { value: "completed", label: "Completed" },
]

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
  const [error, setError] = useState("")

  function act(item: AccountDeletionAdminItem, action: "review" | "complete") {
    if (action === "complete" && !confirmed) return
    setError("")
    mutation.mutate(
      {
        id: item.reference,
        data: {
          action,
          ...(action === "complete"
            ? {
                confirmDeletion: true,
                ...(reason.trim() ? { retentionReason: reason.trim() } : {}),
                ...(until ? { retentionUntil: new Date(until + "T23:59:59+08:00").toISOString() } : {}),
              }
            : {}),
        },
      },
      {
        onSuccess: () => {
          setSelected(null)
          setReason("")
          setUntil("")
          setConfirmed(false)
          query.refetch()
        },
        onError: (e) => setError(e.message),
      },
    )
  }

  function changeStatus(value: RequestStatus) {
    setStatus(value)
    setOffset(0)
    setSelected(null)
  }

  const requests = query.data?.requests ?? []
  const page = Math.floor(offset / PAGE_SIZE) + 1

  return (
    <div className="space-y-6">
      <PageHeader
        title="Account deletion"
        icon={navIcon("/account-deletion")}
        description="Identity-verified requests from the apps and public website. Review promptly; the published completion target is 30 days."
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
        description="Mark a request as reviewing while you check it, then complete the permanent deletion."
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
              {!query.isLoading && !query.isError
                ? ` · ${requests.length} ${requests.length === 1 ? "request" : "requests"} on this page`
                : ""}
            </span>
            <nav aria-label="Request pages" className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={offset === 0 || query.isLoading}
                onClick={() => setOffset((n) => Math.max(0, n - PAGE_SIZE))}
              >
                <ChevronLeft className="mr-1 h-4 w-4" aria-hidden="true" />
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={query.isLoading || query.isError || (query.data?.requests.length ?? 0) < PAGE_SIZE}
                onClick={() => setOffset((n) => n + PAGE_SIZE)}
              >
                Next
                <ChevronRight className="ml-1 h-4 w-4" aria-hidden="true" />
              </Button>
            </nav>
          </div>
        }
      >
        <div className="space-y-4">
          {error && (
            <ErrorState compact title="The request could not be updated" message={error} />
          )}
          {query.isLoading ? (
            <LoadingState label="Loading account deletion requests" rows={3} />
          ) : query.isError ? (
            <ErrorState
              title="Account deletion requests could not be loaded"
              message="The list is empty until it loads. Nothing here is a real empty view."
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
                            <span className="font-normal text-muted-foreground"> · {item.role}</span>
                          </h3>
                          {item.email && <p className="break-all text-sm text-muted-foreground">{item.email}</p>}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {overdue && (
                            <ToneBadge tone="danger" icon={AlertTriangle}>
                              Review overdue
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
                          <dd className="tabular-nums">{new Date(item.requestedAt).toLocaleString()}</dd>
                        </div>
                        <div>
                          <dt className="text-xs font-medium text-muted-foreground">Target</dt>
                          <dd className={overdue ? "font-semibold tabular-nums text-destructive-strong" : "tabular-nums"}>
                            {due.toLocaleDateString()}
                          </dd>
                        </div>
                      </dl>

                      {overdue && (
                        <p className="text-sm font-semibold text-destructive-strong">
                          Review overdue. Contact the requester and resolve the hold.
                        </p>
                      )}

                      {item.retentionReason && (
                        <div className="space-y-1 rounded-lg border p-3 text-sm">
                          <p>
                            <span className="font-medium">Retained records:</span> {item.retentionReason}
                          </p>
                          <p>
                            <span className="font-medium">Retention end:</span>{" "}
                            <span className="tabular-nums">{new Date(item.retentionUntil!).toLocaleDateString()}</span>
                          </p>
                          {Date.parse(item.retentionUntil!) < Date.now() && (
                            <p className="font-semibold text-destructive-strong">
                              Retention has ended. Complete the documented purge/redaction and review any continuing legal
                              hold.
                            </p>
                          )}
                        </div>
                      )}

                      {item.status !== "completed" && (
                        <div className="flex flex-wrap gap-2">
                          <Button disabled={mutation.isPending} variant="outline" onClick={() => act(item, "review")}>
                            Mark reviewing
                          </Button>
                          <Button
                            disabled={mutation.isPending}
                            variant="destructive"
                            aria-expanded={isOpen}
                            onClick={() => {
                              setSelected(item)
                              setReason("")
                              setUntil("")
                              setConfirmed(false)
                              setError("")
                            }}
                          >
                            Review permanent deletion
                          </Button>
                        </div>
                      )}

                      {isOpen && (
                        <div className="space-y-4 border-t pt-4 text-sm">
                          <p>
                            Resolve active journeys/reservations, pending top-ups and wallet balances first. For
                            drivers, reassign or disable an enabled fixed-loop service. The server enforces these holds.
                          </p>
                          <p>
                            Completion permanently removes account credentials/profile/contact data, push tokens,
                            sessions, resets, app feedback, driver-phone GPS and rating comments. Retained operational
                            records use a non-identifying account placeholder.
                          </p>
                          <div className="space-y-1.5">
                            <Label htmlFor={`${headingId}-reason`} className="leading-snug">
                              Specific retention reason, record categories and lawful basis (required when history
                              exists, or when backups must be retained)
                            </Label>
                            <Textarea
                              id={`${headingId}-reason`}
                              value={reason}
                              onChange={(e) => setReason(e.target.value)}
                              maxLength={1000}
                              placeholder="State only the necessary record categories and verified retention basis. Do not include names, email addresses or passwords."
                            />
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor={`${headingId}-until`}>Retention end date</Label>
                            <Input
                              id={`${headingId}-until`}
                              type="date"
                              className="w-full sm:w-56"
                              value={until}
                              onChange={(e) => setUntil(e.target.value)}
                            />
                          </div>
                          <p className="text-muted-foreground">
                            The reason and end date are visible through the private receipt. Confirm applicable backup
                            retention and any service-provider deletion obligations. Do not invent a statutory retention
                            period. Review and purge/redact retained records at the stated end date; this action does
                            not automatically purge shared trip/financial records.
                          </p>
                          <label className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
                            <input
                              type="checkbox"
                              className="mt-0.5 h-4 w-4 shrink-0 accent-destructive"
                              checked={confirmed}
                              onChange={(e) => setConfirmed(e.target.checked)}
                            />
                            <span>
                              I verified this request, resolved service/balance holds and documented any necessary
                              retention. I authorize permanent deletion of this account's erasable personal data.
                            </span>
                          </label>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              variant="destructive"
                              disabled={!confirmed || mutation.isPending}
                              onClick={() => act(item, "complete")}
                            >
                              {mutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                              {mutation.isPending ? "Processing…" : "Permanently delete account data"}
                            </Button>
                            <Button variant="outline" disabled={mutation.isPending} onClick={() => setSelected(null)}>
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
