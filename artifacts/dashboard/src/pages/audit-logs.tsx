import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { getAccessToken } from "@/lib/session"
import { formatPHP } from "@/lib/utils"
import { humanizeStatus, type StatusTone } from "@/lib/status-display"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { PageHeader } from "@/components/page-header"
import { SectionCard } from "@/components/section-card"
import { StatCard, StatGrid } from "@/components/stat-card"
import { SearchInput } from "@/components/search-input"
import { ToneBadge } from "@/components/status-badge"
import { EmptyState, ErrorState, TableSkeletonRows, TableStateRow } from "@/components/query-state"
import { Activity, ScrollText, SearchX, UserCog } from "lucide-react"

const PAGE_SIZE = 50
const COLUMNS = 6

interface AuditLog {
  id: number
  action: string
  amount: number | null
  metadata: Record<string, unknown> | null
  createdAt: string
  actorId: string
  actorEmail: string | null
  targetUserId: string | null
  targetEmail: string | null
  targetName: string | null
}

async function fetchAuditLogs(): Promise<{ logs: AuditLog[] }> {
  const token = await getAccessToken()
  const response = await fetch("/api/audit-logs?limit=50", {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })

  if (!response.ok) {
    throw new Error(`Failed to load audit logs (${response.status})`)
  }

  return response.json()
}

function actionLabel(action: string) {
  switch (action) {
    case "driver.application.approved":
      return "Driver approved"
    case "driver.application.rejected":
      return "Application rejected"
    case "driver.access.revoked":
      return "Driver access revoked"
    default:
      return action
  }
}

/** What staff read: the known label, else the raw key made readable ("wellness.access.granted" -> "Wellness access granted"). */
function displayActionLabel(action: string) {
  const known = actionLabel(action)
  return known === action ? humanizeStatus(action) : known
}

function actionTone(action: string): StatusTone {
  if (action === "driver.application.approved") return "success"
  if (action === "driver.application.rejected" || action === "driver.access.revoked") {
    return "danger"
  }
  if (action.startsWith("wallet.") || action.startsWith("payment.")) return "info"
  return "neutral"
}

function metadataValue(metadata: Record<string, unknown> | null, key: string) {
  const value = metadata?.[key]
  return typeof value === "string" && value.trim() ? value : null
}

const manilaDateTime = new Intl.DateTimeFormat("en-PH", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  timeZone: "Asia/Manila",
})

function formatWhen(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : manilaDateTime.format(date)
}

const CATEGORY_LABEL: Record<string, string> = {
  all: "All activity",
  driver: "Driver security",
  financial: "Financial",
}

export default function AuditLogs() {
  const [category, setCategory] = useState("all")
  const [search, setSearch] = useState("")
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["audit-logs"],
    queryFn: fetchAuditLogs,
  })

  const logs = data?.logs ?? []
  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase()
    return logs.filter((log) => {
      const matchesCategory =
        category === "all" ||
        (category === "driver" && log.action.startsWith("driver.")) ||
        (category === "financial" &&
          (log.action.startsWith("wallet.") || log.action.startsWith("payment.")))
      const reason = metadataValue(log.metadata, "reason") ?? ""
      const matchesSearch =
        !q ||
        actionLabel(log.action).toLowerCase().includes(q) ||
        displayActionLabel(log.action).toLowerCase().includes(q) ||
        (log.actorEmail ?? "").toLowerCase().includes(q) ||
        (log.targetEmail ?? "").toLowerCase().includes(q) ||
        (log.targetName ?? "").toLowerCase().includes(q) ||
        reason.toLowerCase().includes(q)
      return matchesCategory && matchesSearch
    })
  }, [category, logs, search])

  const driverSecurityCount = logs.filter((log) => log.action.startsWith("driver.")).length
  const filtersActive = category !== "all" || search.trim() !== ""

  const clearFilters = () => {
    setCategory("all")
    setSearch("")
  }

  const footer =
    isLoading || error
      ? null
      : filtersActive
        ? `${filteredLogs.length} of the latest ${logs.length} entries match. Search and filters look only at the entries loaded here.`
        : logs.length >= PAGE_SIZE
          ? `Showing the latest ${PAGE_SIZE} entries. Older activity is not listed here.`
          : `Showing ${logs.length} ${logs.length === 1 ? "entry" : "entries"}.`

  return (
    <div className="space-y-6">
      <PageHeader
        title="Audit logs"
        icon={ScrollText}
        description="Security-sensitive and financial administrator activity, newest first."
        meta={[`Latest ${PAGE_SIZE} entries`, "Times are Manila time"]}
      />

      <StatGrid columns={2}>
        <StatCard
          label="Recorded activity"
          icon={Activity}
          loading={isLoading}
          value={error ? "—" : logs.length}
          hint={`Entries loaded (latest ${PAGE_SIZE}) · show all`}
          onClick={() => setCategory("all")}
          active={category === "all"}
        />
        <StatCard
          label="Driver security actions"
          icon={UserCog}
          loading={isLoading}
          value={error ? "—" : driverSecurityCount}
          hint="Approvals, rejections and revoked access · filter"
          onClick={() => setCategory("driver")}
          active={category === "driver"}
        />
      </StatGrid>

      <SectionCard
        title="Security monitoring"
        description="Who performed each privileged action, who it affected, and why."
        flush
        footer={footer}
        actions={
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
            <SearchInput
              label="Search administrator, driver or reason"
              placeholder="Administrator, driver or reason…"
              value={search}
              onValueChange={setSearch}
              className="sm:w-64"
            />
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger className="w-full sm:w-44" aria-label="Activity type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{CATEGORY_LABEL.all}</SelectItem>
                <SelectItem value="driver">{CATEGORY_LABEL.driver}</SelectItem>
                <SelectItem value="financial">{CATEGORY_LABEL.financial}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        }
      >
        <div className="max-h-[70vh] overflow-auto">
          <Table>
            <TableHeader className="sticky top-0 z-10 bg-surface-sunken">
              <TableRow>
                <TableHead>Action</TableHead>
                <TableHead>Administrator</TableHead>
                <TableHead>Target user</TableHead>
                <TableHead>Details</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead className="whitespace-nowrap">When</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableSkeletonRows columns={COLUMNS} label="Loading audit logs" />
              ) : error ? (
                <TableStateRow colSpan={COLUMNS}>
                  <ErrorState
                    className="m-4"
                    title="Audit logs could not be loaded"
                    message="Nothing below is a real empty log: the entries did not load."
                    details={error instanceof Error ? error.message : undefined}
                    onRetry={() => refetch()}
                    retrying={isFetching}
                  />
                </TableStateRow>
              ) : filteredLogs.length === 0 ? (
                <TableStateRow colSpan={COLUMNS}>
                  {logs.length === 0 ? (
                    <EmptyState
                      compact
                      icon={ScrollText}
                      title="No audit logs yet"
                      description="Privileged actions such as driver approvals appear here as they happen."
                    />
                  ) : (
                    <EmptyState
                      compact
                      icon={SearchX}
                      title="No activity matches these filters"
                      description={`Filter: ${CATEGORY_LABEL[category] ?? category}${search.trim() ? `, search "${search.trim()}"` : ""}.`}
                      action={
                        <Button type="button" variant="outline" size="sm" onClick={clearFilters}>
                          Clear filters
                        </Button>
                      }
                    />
                  )}
                </TableStateRow>
              ) : (
                filteredLogs.map((log) => {
                  const reason = metadataValue(log.metadata, "reason")
                  const previousStatus = metadataValue(log.metadata, "previousStatus")
                  const newStatus = metadataValue(log.metadata, "newStatus")
                  const label = displayActionLabel(log.action)
                  return (
                    <TableRow key={log.id}>
                      <TableCell className="align-top">
                        <ToneBadge tone={actionTone(log.action)} title={log.action}>
                          {label}
                        </ToneBadge>
                      </TableCell>
                      <TableCell className="align-top text-sm">
                        {log.actorEmail ?? <span className="font-mono text-xs">{log.actorId.slice(0, 8)}</span>}
                      </TableCell>
                      <TableCell className="align-top text-sm">
                        <p>
                          {log.targetName ?? log.targetEmail ?? (log.targetUserId ? (
                            <span className="font-mono text-xs">{`${log.targetUserId.slice(0, 8)}...`}</span>
                          ) : (
                            <span className="text-muted-foreground">-</span>
                          ))}
                        </p>
                        {log.targetName && log.targetEmail && <p className="text-xs text-muted-foreground">{log.targetEmail}</p>}
                      </TableCell>
                      <TableCell className="max-w-xs align-top text-sm text-muted-foreground">
                        <p className="whitespace-normal">
                          {reason ?? (previousStatus && newStatus ? `${previousStatus} to ${newStatus}` : "-")}
                        </p>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right align-top font-medium tabular-nums">
                        {log.amount != null ? formatPHP(log.amount) : <span className="text-muted-foreground">-</span>}
                      </TableCell>
                      <TableCell className="whitespace-nowrap align-top text-sm tabular-nums text-muted-foreground">
                        <time dateTime={log.createdAt}>{formatWhen(log.createdAt)}</time>
                      </TableCell>
                    </TableRow>
                  )
                })
              )}
            </TableBody>
          </Table>
        </div>
      </SectionCard>
    </div>
  )
}
