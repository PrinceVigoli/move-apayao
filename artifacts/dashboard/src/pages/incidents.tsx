import { useMemo, useRef, useState } from "react"
import { useSearch } from "wouter"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
  getListIncidentsQueryKey,
  useListIncidents,
  type IncidentReport,
  type IncidentType,
  type ListIncidentsParams,
} from "@workspace/api-client-react"
import { useToast } from "@/hooks/use-toast"
import { useAuth } from "@/lib/auth-context"
import { dateTime } from "@/lib/dates"
import { singleFlight } from "@/lib/driver-approval"
import { saveStatus } from "@/lib/incident-save"
import {
  INCIDENT_TYPES,
  incidentTypeFromSearch,
  incidentTypeLabel,
  incidentTypeWord,
  incidentsViewFor,
  reportCountText,
  reportStatus,
  statusQuestion,
  whoMayClose,
} from "@/lib/incidents-view"
import { loadState } from "@/lib/load-state"
import { requestErrorText } from "@/lib/request-error"
import { formatSosPosition } from "@/lib/sos"
import { cn } from "@/lib/utils"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Button } from "@/components/ui/button"
import { ReportControl, ReportQuestionView, reportControlId, type ReportQuestion } from "@/components/incident-status"
import { PageHeader } from "@/components/page-header"
import { navIcon } from "@/components/nav-icons"
import { SectionCard } from "@/components/section-card"
import { StatusBadge, ToneBadge } from "@/components/status-badge"
import { EmptyState, ErrorState, TableSkeletonRows } from "@/components/query-state"
import {
  AlertTriangle,
  Check,
  ClipboardList,
  Copy,
  MapPin,
  MessageSquareWarning,
  ShieldAlert,
  Siren,
  Waves,
  Wrench,
} from "lucide-react"

const PAGE_SIZE = 50
const COLUMN_COUNT = 6
const MINUTE_MS = 60_000
const STATUS_FILTER_ID = "report-status-filter"

function TypeIcon({ type }: { type: string }) {
  const props = { className: "h-4 w-4 shrink-0", "aria-hidden": true as const }
  switch (type) {
    case "accident":
      return <AlertTriangle {...props} className={cn(props.className, "text-destructive-strong")} />
    case "flood":
      return <Waves {...props} className={cn(props.className, "text-info")} />
    case "safety_report":
      return <ShieldAlert {...props} className={cn(props.className, "text-destructive-strong")} />
    case "fleet_issue":
      return <Wrench {...props} className={cn(props.className, "text-warning")} />
    case "sos":
      return <Siren {...props} className={cn(props.className, "text-destructive-strong")} />
    case "chat_report":
      return <MessageSquareWarning {...props} className={cn(props.className, "text-warning")} />
    default:
      return <AlertTriangle {...props} className={cn(props.className, "text-muted-foreground")} />
  }
}

function SeverityBadge({ severity }: { severity: string }) {
  // Critical gets a solid, static badge (no pulsing) so it stands out without motion.
  if (severity === "critical") {
    return (
      <ToneBadge tone="danger" className="border-transparent bg-destructive-strong text-white dark:bg-destructive">
        Critical
      </ToneBadge>
    )
  }
  return <StatusBadge domain="incidentSeverity" status={severity} />
}

/** A shortened reporter id with a copy button; the full id stays in the title and the clipboard. */
function ReporterId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false)
  const short = id.length > 10 ? `${id.slice(0, 8)}…` : id
  const canCopy = typeof navigator !== "undefined" && Boolean(navigator.clipboard)
  return (
    <span className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground">
      Reported by <span className="font-mono" title={id}>{short}</span>
      {canCopy && (
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(id).then(
              () => {
                setCopied(true)
                window.setTimeout(() => setCopied(false), 1500)
              },
              () => undefined,
            )
          }}
          aria-label={copied ? "Reporter ID copied" : "Copy reporter ID"}
          title="Copy reporter ID"
          className="inline-flex h-11 w-11 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-6 sm:w-6"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
        </button>
      )}
    </span>
  )
}

export default function Incidents() {
  const [statusFilter, setStatusFilter] = useState<"all" | IncidentReport["status"]>("all")
  // `/incidents?type=sos` (the SOS page's "SOS history" link) opens filtered.
  const search = useSearch()
  const [typeFilter, setTypeFilter] = useState<IncidentType | "all">(() => incidentTypeFromSearch(search) ?? "all")
  const { toast } = useToast()

  // A municipal admin sees only their own town's SOS history: the type is
  // forced to SOS, with no type filter and no status controls (the server
  // enforces the same; see lib/incidents-view).
  const { user } = useAuth()
  const view = incidentsViewFor(user?.role, typeFilter === "all" ? null : typeFilter)

  // The type filter is applied by the server (`GET /incidents?type=`).
  const params: ListIncidentsParams = { limit: PAGE_SIZE, offset: 0, ...(view.type == null ? {} : { type: view.type as IncidentType }) }
  const list = useListIncidents(params, {
    query: {
      queryKey: getListIncidentsQueryKey(params),
      // Not for a town: that it looked at its list stands in the audit logs.
      refetchInterval: view.canChangeStatus && MINUTE_MS,
    },
  })
  const state = loadState(list)
  const incidents = list.data?.reports ?? []
  const filtered = statusFilter === "all" ? incidents : incidents.filter((incident) => incident.status === statusFilter)
  const isFiltered = statusFilter !== "all" || (view.showTypeFilter && typeFilter !== "all")

  const queryClient = useQueryClient()
  const review = useMutation(saveStatus(queryClient))
  const startReview = (report: IncidentReport) =>
    review.mutateAsync({ id: report.id, status: "reviewing" }).catch((error: unknown) =>
      toast({
        title: `${incidentTypeLabel(report.type)} #${report.id} was not changed`,
        description: requestErrorText(error),
        variant: "destructive",
      }),
    )

  const [question, setQuestion] = useState<ReportQuestion | null>(null)
  // The last question keeps its words while the dialog fades out.
  const lastQuestion = useRef(question)
  if (question) lastQuestion.current = question
  const answer = useMutation(saveStatus(queryClient))
  const saveAnswer = useMemo(() => singleFlight(answer.mutateAsync), [answer.mutateAsync])
  const confirm = async ({ report, to }: ReportQuestion) => {
    setQuestion({ report, to })
    try {
      await saveAnswer({ id: report.id, status: to })
    } catch (error) {
      setQuestion({ report, to, error: requestErrorText(error) })
      return
    }
    setQuestion(null)
    toast({ title: statusQuestion(report.type, to).done, description: `${incidentTypeLabel(report.type)} #${report.id}` })
  }

  const count = incidents.length
  const footer = count === 0
    ? null
    : `Showing ${count >= PAGE_SIZE ? `the latest ${PAGE_SIZE}` : count} ${view.type === "sos" ? "SOS" : count === 1 ? "report" : "reports"}${view.type && view.type !== "sos" ? ` of type ${incidentTypeWord(view.type)}` : ""}.${statusFilter === "all" ? "" : ` The status filter looks only at ${count === 1 ? "this one" : `these ${count}`}.`}`

  return (
    <div className="space-y-6">
      <PageHeader
        title={view.title}
        icon={navIcon("/incidents")}
        description={view.description}
        meta={["Newest first", "Times are Manila time"]}
      />

      <SectionCard
        title={view.showTypeFilter ? "Incident log" : "SOS log"}
        description={reportCountText(incidents, view)}
        flush
        footer={footer}
        actions={
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap">
            {view.showTypeFilter && (
              <Select value={typeFilter} onValueChange={(value) => setTypeFilter(value as typeof typeFilter)}>
                <SelectTrigger aria-label="Filter by type" className="h-11 w-full sm:h-10 sm:w-[180px]">
                  <SelectValue placeholder="Filter by type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All types</SelectItem>
                  {INCIDENT_TYPES.map((type) => (
                    <SelectItem key={type} value={type}>{incidentTypeLabel(type)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Select value={statusFilter} onValueChange={(value) => setStatusFilter(value as typeof statusFilter)}>
              <SelectTrigger id={STATUS_FILTER_ID} aria-label="Filter by status" className="h-11 w-full sm:h-10 sm:w-[190px]">
                <SelectValue placeholder="Filter by status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                {Object.entries(view.statusLabels).map(([status, label]) => (
                  <SelectItem key={status} value={status}>{label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        }
      >
        {state === "old" && (
          <ErrorState
            compact
            className="m-4"
            title="The list is not up to date"
            message="The last try to load it did not work. The page keeps trying."
            onRetry={() => list.refetch()}
            retrying={list.isFetching}
          />
        )}
        {/* These two stand outside of the table: it is wider than a phone, so they would be cut off in it. */}
        {state === "failed" ? (
          <ErrorState
            className="m-4"
            title={`The ${view.noun} could not be loaded`}
            message="This does not mean that there are none. The page keeps trying."
            onRetry={() => list.refetch()}
            retrying={list.isFetching}
          />
        ) : state !== "loading" && filtered.length === 0 ? (
          <EmptyState
            compact
            icon={ClipboardList}
            title={isFiltered ? "Nothing fits the filter" : view.emptyText}
            action={
              isFiltered ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-11 sm:h-9"
                  onClick={() => {
                    setStatusFilter("all")
                    setTypeFilter("all")
                  }}
                >
                  Clear filters
                </Button>
              ) : undefined
            }
          />
        ) : (
          <Table className="min-w-[900px]">
            <TableHeader className="bg-surface-sunken">
              <TableRow className="hover:bg-transparent">
                <TableHead scope="col">Type & severity</TableHead>
                <TableHead scope="col" className="min-w-[250px]">Description</TableHead>
                <TableHead scope="col">Location</TableHead>
                <TableHead scope="col">Status</TableHead>
                <TableHead scope="col" className="text-right">Reported</TableHead>
                <TableHead scope="col" className="text-right">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {state === "loading" ? (
                <TableSkeletonRows columns={COLUMN_COUNT} rows={3} label={`Loading the ${view.noun}`} />
              ) : (
                filtered.map((incident) => {
                  const status = reportStatus(incident)
                  const closer = whoMayClose(incident, view)
                  return (
                    <TableRow
                      key={incident.id}
                      className={cn(
                        incident.status === "open" &&
                          (incident.severity === "critical" || incident.severity === "high") &&
                          "bg-destructive/5 hover:bg-destructive/10",
                      )}
                    >
                      <TableCell className="align-top">
                        <div className="flex flex-col items-start gap-2">
                          <div className="flex items-center gap-1.5 text-sm font-medium">
                            <TypeIcon type={incident.type} />
                            {incidentTypeLabel(incident.type)}
                          </div>
                          {incident.type === "sos" && incident.vehiclePlate && (
                            <span className="text-xs text-muted-foreground">{incident.vehiclePlate}</span>
                          )}
                          {incident.tripId != null && (
                            <span className="font-mono text-xs text-muted-foreground">Trip #{incident.tripId}</span>
                          )}
                          <SeverityBadge severity={incident.severity} />
                        </div>
                      </TableCell>
                      <TableCell className="align-top">
                        <p className="wrap-anywhere text-sm font-medium leading-relaxed">
                          {incident.description || <span className="font-normal text-muted-foreground">No description</span>}
                        </p>
                        <ReporterId id={incident.reporterId} />
                      </TableCell>
                      <TableCell className="align-top">
                        <div className="flex w-fit items-center gap-1.5 rounded bg-surface-sunken px-2 py-1 font-mono text-sm tabular-nums text-muted-foreground">
                          <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                          {/* An SOS raised without a fix has null coordinates. */}
                          {formatSosPosition(incident.lat, incident.lon)}
                        </div>
                      </TableCell>
                      <TableCell className="align-top">
                        <ToneBadge tone={status.tone}>{status.label}</ToneBadge>
                        {closer && <p className="mt-1.5 text-xs text-muted-foreground">{closer}</p>}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right align-top text-sm tabular-nums text-muted-foreground">
                        {dateTime(incident.createdAt)}
                      </TableCell>
                      <TableCell className="text-right align-top">
                        <ReportControl
                          report={incident}
                          canChange={view.canChangeStatus}
                          saving={review.isPending && review.variables.id === incident.id}
                          onReview={() => void startReview(incident)}
                          onAsk={(to) => setQuestion({ report: incident, to })}
                        />
                      </TableCell>
                    </TableRow>
                  )
                })
              )}
            </TableBody>
          </Table>
        )}
      </SectionCard>

      {lastQuestion.current && (
        <ReportQuestionView
          question={lastQuestion.current}
          open={question !== null}
          pending={answer.isPending}
          onCancel={() => setQuestion(null)}
          onConfirm={() => question && void confirm(question)}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            // A report that left the filtered list has no control any more.
            const control = lastQuestion.current && document.getElementById(reportControlId(lastQuestion.current.report.id))
            ;(control ?? document.getElementById(STATUS_FILTER_ID))?.focus()
          }}
        />
      )}
    </div>
  )
}
