import { useState } from "react"
import { Link, useSearch } from "wouter"
import {
  IncidentType,
  getListIncidentsQueryKey,
  useListIncidents,
  useUpdateIncident,
  type ListIncidentsParams,
} from "@workspace/api-client-react"
import type { IncidentReport } from "@workspace/api-client-react"
import { useToast } from "@/hooks/use-toast"
import { formatSosPosition, sosDetailPath, sosTime } from "@/lib/sos"
import { useAuth } from "@/lib/auth-context"
import { incidentsViewFor } from "@/lib/incidents-view"
import { cn } from "@/lib/utils"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Button } from "@/components/ui/button"
import { PageHeader } from "@/components/page-header"
import { navIcon } from "@/components/nav-icons"
import { SectionCard } from "@/components/section-card"
import { StatusBadge, ToneBadge } from "@/components/status-badge"
import { EmptyState, ErrorState, TableSkeletonRows, TableStateRow } from "@/components/query-state"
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

const TYPE_LABELS: Record<IncidentType, string> = {
  accident: "Accident",
  flood: "Flood",
  fleet_issue: "Fleet issue",
  safety_report: "Safety report",
  chat_report: "Chat report",
  sos: "SOS",
}

function typeFromSearch(search: string): IncidentType | "all" {
  const value = new URLSearchParams(search).get("type")
  return value && Object.hasOwn(TYPE_LABELS, value) ? (value as IncidentType) : "all"
}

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
          className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
        </button>
      )}
    </span>
  )
}

export default function Incidents() {
  const [statusFilter, setStatusFilter] = useState<string>("all")
  // `/incidents?type=sos` (the SOS page's "SOS history" link) opens filtered.
  const search = useSearch()
  const [typeFilter, setTypeFilter] = useState<IncidentType | "all">(() => typeFromSearch(search))
  const { toast } = useToast()

  // A municipal admin sees only their own town's SOS history: the type is
  // forced to SOS, with no type filter and no status controls (the server
  // enforces the same; see lib/incidents-view).
  const { user } = useAuth()
  const view = incidentsViewFor(user?.role, typeFilter === "all" ? null : typeFilter)

  // The type filter is applied by the server (`GET /incidents?type=`).
  const params: ListIncidentsParams = { limit: PAGE_SIZE, offset: 0, ...(view.type == null ? {} : { type: view.type as IncidentType }) }
  const { data, isLoading, isError, isFetching, refetch } = useListIncidents(params, {
    query: { queryKey: getListIncidentsQueryKey(params) },
  })

  const updateIncident = useUpdateIncident()

  const incidents: IncidentReport[] = data?.reports ?? []
  const filtered = statusFilter === "all" ? incidents : incidents.filter(i => i.status === statusFilter)
  const openCount = incidents.filter((incident) => incident.status === "open").length

  const handleStatusChange = (id: number, newStatus: "reviewing" | "resolved") => {
    updateIncident.mutate(
      { id, data: { status: newStatus } },
      {
        onSuccess: () => refetch(),
        onError: (error) => {
          // SOS rows act through the SOS view (confirm step, SOS copy);
          // anything else that fails here gets the server's message.
          const data = (error as { data?: { error?: unknown } | null }).data
          toast({
            title: "Could not update incident",
            description: typeof data?.error === "string" ? data.error : error.message || "Please try again.",
            variant: "destructive",
          })
          void refetch()
        },
      },
    )
  }

  const footer = isLoading || isError
    ? null
    : `Showing ${incidents.length >= PAGE_SIZE ? `the latest ${PAGE_SIZE}` : incidents.length} ${incidents.length === 1 ? "report" : "reports"}${view.showTypeFilter && typeFilter !== "all" ? ` of type ${TYPE_LABELS[typeFilter].toLowerCase()}` : ""}.${statusFilter !== "all" ? ` The status filter applies to these ${incidents.length}.` : ""}`

  return (
    <div className="space-y-6">
      <PageHeader
        title={view.title}
        icon={navIcon("/incidents")}
        description={view.description}
        meta={["Newest first", "Times are Manila time"]}
      />

      <SectionCard
        title={view.title === "Incidents" ? "Incident log" : "SOS log"}
        description={
          data && !isError
            ? openCount > 0
              ? `${openCount} open in the latest ${incidents.length}`
              : `None open in the latest ${incidents.length}`
            : undefined
        }
        flush
        footer={footer}
        actions={
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap">
            {view.showTypeFilter && (
              <Select value={typeFilter} onValueChange={(value) => setTypeFilter(value as IncidentType | "all")}>
                <SelectTrigger aria-label="Filter by type" className="w-full sm:w-[180px]">
                  <SelectValue placeholder="Filter by type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All types</SelectItem>
                  {(Object.keys(TYPE_LABELS) as IncidentType[]).map((type) => (
                    <SelectItem key={type} value={type}>{TYPE_LABELS[type]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger aria-label="Filter by status" className="w-full sm:w-[160px]">
                <SelectValue placeholder="Filter by status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="open">Open</SelectItem>
                <SelectItem value="reviewing">Reviewing</SelectItem>
                <SelectItem value="resolved">Resolved</SelectItem>
              </SelectContent>
            </Select>
          </div>
        }
      >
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
            {isLoading ? (
              <TableSkeletonRows columns={COLUMN_COUNT} rows={3} label="Loading incidents" />
            ) : isError ? (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <ErrorState
                  className="m-4"
                  title="Incidents could not be loaded"
                  message="This does not mean there are no incidents. The list stays empty until it loads."
                  onRetry={() => refetch()}
                  retrying={isFetching}
                />
              </TableStateRow>
            ) : filtered.length === 0 ? (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <EmptyState
                  compact
                  icon={ClipboardList}
                  title={view.emptyText}
                  action={
                    statusFilter !== "all" || (view.showTypeFilter && typeFilter !== "all") ? (
                      <Button
                        variant="outline"
                        size="sm"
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
              </TableStateRow>
            ) : (
              filtered.map((incident) => {
                const typeLabel = TYPE_LABELS[incident.type] ?? incident.type.replace(/_/g, " ")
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
                          {typeLabel}
                        </div>
                        {incident.type === "sos" && incident.vehiclePlate && (
                          <span className="text-xs text-muted-foreground">{incident.vehiclePlate}</span>
                        )}
                        {incident.type === "sos" && incident.cancelledByReporter && (
                          <span className="text-xs text-muted-foreground">Cancelled by driver</span>
                        )}
                        {incident.tripId != null && (
                          <span className="font-mono text-xs text-muted-foreground">Trip #{incident.tripId}</span>
                        )}
                        <SeverityBadge severity={incident.severity} />
                      </div>
                    </TableCell>
                    <TableCell className="align-top">
                      <p className="text-sm font-medium leading-relaxed">
                        {incident.description || <span className="font-normal text-muted-foreground">No description provided</span>}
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
                      <StatusBadge domain="incidentStatus" status={incident.status} />
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right align-top text-sm tabular-nums text-muted-foreground">
                      {sosTime(incident.createdAt)}
                    </TableCell>
                    <TableCell className="text-right align-top">
                      {incident.type === "sos" ? (
                        // SOS act through the SOS view: confirm step, map and SOS-specific 409 copy.
                        <Button asChild size="sm" variant="outline" className="h-8 w-[120px] text-xs">
                          <Link href={sosDetailPath(incident.id)} aria-label={`Open SOS #${incident.id}`}>
                            Open SOS
                          </Link>
                        </Button>
                      ) : !view.canChangeStatus ? null : (
                        <Select
                          value={incident.status}
                          onValueChange={(val: any) => handleStatusChange(incident.id, val)}
                          disabled={incident.status === "resolved"}
                        >
                          <SelectTrigger
                            className="ml-auto h-8 w-[120px] text-xs"
                            aria-label={`Change status of ${typeLabel.toLowerCase()} #${incident.id}`}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="open" disabled>Open</SelectItem>
                            <SelectItem value="reviewing">Reviewing</SelectItem>
                            <SelectItem value="resolved">Resolved</SelectItem>
                          </SelectContent>
                        </Select>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })
            )}
          </TableBody>
        </Table>
      </SectionCard>
    </div>
  )
}
