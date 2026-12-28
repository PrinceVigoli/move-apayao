import { useMemo, useRef, useState } from "react"
import { useInfiniteQuery } from "@tanstack/react-query"
import { customFetch } from "@workspace/api-client-react"
import { auditCountText, olderLines } from "@/lib/audit-lines"
import { AUDIT_GROUPS, auditGroup, auditPeople, auditWords, type AuditGroup, type AuditLog, type AuditPerson } from "@/lib/audit-words"
import { dateTime } from "@/lib/dates"
import { singleFlight } from "@/lib/driver-approval"
import { loadState } from "@/lib/load-state"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { navIcon } from "@/components/nav-icons"
import { PageHeader } from "@/components/page-header"
import { SectionCard } from "@/components/section-card"
import { StatCard, StatGrid } from "@/components/stat-card"
import { SearchInput } from "@/components/search-input"
import { EmptyState, ErrorState, TableSkeletonRows } from "@/components/query-state"
import { Activity, Loader2, ScrollText, SearchX, UserCog } from "lucide-react"

const COLUMNS = 4

const askServer = async (limit: number, offset: number) =>
  (await customFetch<{ logs: AuditLog[] }>(`/api/audit-logs?limit=${limit}&offset=${offset}`)).logs

/** A line as it is read here. What stands in it can be searched. */
function readLine(log: AuditLog) {
  const words = auditWords(log)
  const people = auditPeople(log)
  const at = dateTime(log.createdAt)
  const text = [words.title, words.detail, people.by.name, people.by.email, people.about?.name, people.about?.email, at]
  return { id: log.id, createdAt: log.createdAt, at, group: auditGroup(log.action), ...words, ...people, text: text.join(" ").toLowerCase() }
}

function Person({ person }: { person: AuditPerson | null }) {
  if (!person) return <span className="text-muted-foreground">—</span>
  return (
    <>
      <p className="wrap-anywhere">{person.name}</p>
      {person.email && <p className="wrap-anywhere text-xs text-muted-foreground">{person.email}</p>}
    </>
  )
}

function Line({ line }: { line: ReturnType<typeof readLine> }) {
  const time = <time dateTime={line.createdAt}>{line.at}</time>
  return (
    <TableRow>
      <TableCell className="align-top">
        <p className="font-medium">{line.title}</p>
        {line.detail && <p className="wrap-anywhere mt-0.5 text-muted-foreground">{line.detail}</p>}
        {/* A phone has room for one column. */}
        <div className="mt-1.5 space-y-0.5 text-xs text-muted-foreground sm:hidden">
          <p>{time}</p>
          <p className="wrap-anywhere">Done by {line.by.name}</p>
          {line.about && <p className="wrap-anywhere">About {line.about.name}</p>}
        </div>
      </TableCell>
      <TableCell className="hidden align-top sm:table-cell"><Person person={line.by} /></TableCell>
      <TableCell className="hidden align-top sm:table-cell"><Person person={line.about} /></TableCell>
      <TableCell className="hidden whitespace-nowrap align-top tabular-nums text-muted-foreground sm:table-cell">{time}</TableCell>
    </TableRow>
  )
}

export default function AuditLogs() {
  const [group, setGroup] = useState<AuditGroup | "all">("all")
  const [search, setSearch] = useState("")
  const list = useInfiniteQuery({
    queryKey: ["audit-logs"],
    queryFn: ({ pageParam }) => olderLines(askServer, pageParam),
    initialPageParam: [] as AuditLog[],
    getNextPageParam: (last, pages) => (last.end ? undefined : pages.flatMap((page) => page.lines)),
    // Without internet the request fails, and the page says so. Else it would only wait.
    networkMode: "always",
  })
  const state = loadState(list)
  const pages = list.data?.pages
  const lines = useMemo(() => (pages ?? []).flatMap((page) => page.lines).map(readLine), [pages])

  const words = search.trim().toLowerCase()
  const isFiltered = group !== "all" || words !== ""
  const fitting = lines.filter((line) => (group === "all" || line.group === group) && line.text.includes(words))

  /** Two buttons go away when they are pressed. The keyboard then goes on from the sentence with the count. */
  const countRef = useRef<HTMLParagraphElement>(null)
  const loadOlder = useMemo(() => singleFlight(list.fetchNextPage), [list.fetchNextPage])
  const showOlder = async () => {
    const { hasNextPage } = await loadOlder()
    if (!hasNextPage) countRef.current?.focus()
  }
  const olderFailed = list.isFetchNextPageError && !list.isFetchingNextPage
  const hasLines = lines.length > 0

  return (
    <div className="space-y-6">
      <PageHeader
        title="Audit logs"
        icon={navIcon("/audit-logs")}
        description="What was done, by whom, and what was changed."
        meta={["Newest first", "Times are Manila time"]}
      />

      <StatGrid columns={2}>
        <StatCard
          label="Newest lines"
          icon={Activity}
          loading={state === "loading"}
          value={state === "failed" ? "—" : lines.length}
          hint="Of every kind · show all"
          onClick={() => setGroup("all")}
          active={group === "all"}
        />
        <StatCard
          label="About drivers"
          icon={UserCog}
          loading={state === "loading"}
          value={state === "failed" ? "—" : lines.filter((line) => line.group === "drivers").length}
          hint="Approved, rejected, access revoked and more · show only these"
          onClick={() => setGroup("drivers")}
          active={group === "drivers"}
        />
      </StatGrid>

      <SectionCard
        title="What was done"
        description="Search and filter look only at the lines shown here, not at older ones."
        flush
        toolbar={
          <>
            <SearchInput
              label="Search the lines shown here"
              placeholder="Name, e-mail, number or word…"
              value={search}
              onValueChange={setSearch}
              inputClassName="h-11 sm:h-10"
            />
            <Select value={group} onValueChange={(value) => setGroup(value as typeof group)}>
              <SelectTrigger aria-label="Show only" className="h-11 w-full sm:h-10 sm:w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Everything</SelectItem>
                {Object.entries(AUDIT_GROUPS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>{label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </>
        }
        footer={
          hasLines && (
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <p ref={countRef} role="status" tabIndex={-1}>
                {auditCountText({ lines: lines.length, end: !list.hasNextPage, fitting: isFiltered ? fitting.length : undefined })}
              </p>
              {olderFailed && (
                <p role="alert" className="font-medium text-destructive-strong">
                  The older lines could not be loaded. Check your connection and try again.
                </p>
              )}
              {list.hasNextPage && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-11 aria-disabled:opacity-50 sm:h-9"
                  // Not `disabled`: a button that is switched off loses the keyboard focus.
                  aria-disabled={list.isFetchingNextPage || undefined}
                  onClick={() => void showOlder()}
                >
                  {list.isFetchingNextPage && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                  {list.isFetchingNextPage ? "Loading older lines…" : "Show older lines"}
                </Button>
              )}
            </div>
          )
        }
      >
        {state === "old" && !list.isFetchNextPageError && (
          <ErrorState
            compact
            className="m-4"
            title="The list is not up to date"
            message="The last try to load it did not work."
            onRetry={() => list.refetch()}
            retrying={list.isFetching}
          />
        )}
        {/* These stand outside of the table, where nothing can be cut off on a phone. */}
        {state === "failed" ? (
          <ErrorState
            className="m-4"
            title="The audit logs could not be loaded"
            message="This does not mean that nothing was done. Check your connection and try again."
            onRetry={() => list.refetch()}
            retrying={list.isFetching}
          />
        ) : state !== "loading" && !hasLines ? (
          <EmptyState
            compact
            icon={ScrollText}
            title="Nothing is written down yet"
            description="A line comes for everything that is done here: a driver approved, a fare changed, an SOS taken."
          />
        ) : hasLines && fitting.length === 0 ? (
          <EmptyState
            compact
            icon={SearchX}
            title="Nothing fits"
            description={list.hasNextPage ? "Older lines can still fit: show them with the button below." : undefined}
            action={
              <Button
                variant="outline"
                size="sm"
                className="h-11 sm:h-9"
                onClick={() => {
                  setGroup("all")
                  setSearch("")
                  countRef.current?.focus()
                }}
              >
                Show everything
              </Button>
            }
          />
        ) : (
          <Table>
            <TableHeader className="bg-surface-sunken">
              <TableRow className="hover:bg-transparent">
                <TableHead scope="col" className="sm:w-[45%]">What was done</TableHead>
                <TableHead scope="col" className="hidden sm:table-cell">Done by</TableHead>
                <TableHead scope="col" className="hidden sm:table-cell">About</TableHead>
                <TableHead scope="col" className="hidden sm:table-cell">When</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {state === "loading" ? (
                <TableSkeletonRows columns={COLUMNS} label="Loading the audit logs" />
              ) : (
                fitting.map((line) => <Line key={line.id} line={line} />)
              )}
            </TableBody>
          </Table>
        )}
      </SectionCard>
    </div>
  )
}
