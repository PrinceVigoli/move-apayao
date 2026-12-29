import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getListFeedbackQueryKey, useListFeedback, useUpdateFeedback } from "@workspace/api-client-react";
import { ChevronLeft, ChevronRight, MessageSquare, RefreshCw } from "lucide-react";
import { dateTime } from "@/lib/dates";
import { loadState } from "@/lib/load-state";
import { failedTitle, requestErrorText } from "@/lib/request-error";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/page-header"
import { navIcon } from "@/components/nav-icons";
import { SectionCard } from "@/components/section-card";
import { FilterChips } from "@/components/filter-chips";
import { StatusBadge, ToneBadge } from "@/components/status-badge";
import { EmptyState, ErrorState, NotUpToDate, TableSkeletonRows, TableStateRow } from "@/components/query-state";

const PAGE_SIZE = 50;
const COLUMN_COUNT = 5;

type StatusFilter = "all" | "open" | "reviewing" | "resolved";

const categoryLabels: Record<string, string> = { bug: "App bug", suggestion: "Suggestion", other: "Other feedback" };
const platformLabels: Record<string, string> = { android: "Android", ios: "iPhone", web: "Website" };

const STATUS_OPTIONS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "open", label: "Open" },
  { value: "reviewing", label: "Reviewing" },
  { value: "resolved", label: "Resolved" },
];

export default function Feedback() {
  const [status, setStatus] = useState<StatusFilter>("all");
  const [offset, setOffset] = useState(0);
  const [problem, setProblem] = useState<{ title: string; message: string } | null>(null);
  const client = useQueryClient();
  const list = useListFeedback({
    limit: PAGE_SIZE,
    offset,
    status: status === "all" ? undefined : status,
  });
  const { data, isFetching, refetch } = list;
  const state = loadState(list);
  const update = useUpdateFeedback();

  const changeStatus = (id: number, value: string) => {
    if (value !== "open" && value !== "reviewing" && value !== "resolved") return;
    setProblem(null);
    update.mutate(
      { id, data: { status: value } },
      {
        onError: (error) =>
          setProblem({
            title: failedTitle(error, "Status not changed", "the status was changed"),
            message: requestErrorText(error),
          }),
        // Also after an error: a change without an answer may be saved.
        onSettled: () => client.invalidateQueries({ queryKey: getListFeedbackQueryKey() }),
      },
    );
  };

  const turnTo = (first: number) => {
    setOffset(first);
    setProblem(null);
  };

  const changeFilter = (value: StatusFilter) => {
    setStatus(value);
    turnTo(0);
  };

  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const rows = data?.feedback ?? [];
  const canGoNext = rows.length >= PAGE_SIZE;

  return (
    <div className="space-y-6">
      <PageHeader
        title="App feedback"
        icon={navIcon("/feedback")}
        description="Review app bugs and suggestions from passengers and follow up on reported problems."
        meta={["Newest first", `${PAGE_SIZE} per page`]}
      />

      <SectionCard
        title="Feedback inbox"
        flush
        actions={
          <>
            <FilterChips<StatusFilter>
              label="Feedback status"
              size="sm"
              value={status}
              onValueChange={changeFilter}
              options={STATUS_OPTIONS}
            />
            <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
              <RefreshCw className={`mr-2 h-4 w-4 ${isFetching ? "motion-safe:animate-spin" : ""}`} aria-hidden="true" />
              Refresh
            </Button>
          </>
        }
        footer={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>
              Page {page}
              {data ? ` · ${rows.length} ${rows.length === 1 ? "item" : "items"} on this page` : ""}
            </span>
            <nav aria-label="Feedback pages" className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-8 bg-card"
                disabled={offset === 0 || state === "loading"}
                onClick={() => turnTo(Math.max(0, offset - PAGE_SIZE))}
              >
                <ChevronLeft className="mr-1 h-4 w-4" aria-hidden="true" />
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-8 bg-card"
                disabled={!canGoNext}
                onClick={() => turnTo(offset + PAGE_SIZE)}
              >
                Next
                <ChevronRight className="ml-1 h-4 w-4" aria-hidden="true" />
              </Button>
            </nav>
          </div>
        }
      >
        {problem && (
          <div className="border-b p-4">
            <ErrorState compact {...problem} />
          </div>
        )}
        <NotUpToDate query={list} className="m-4" />
        <Table className="min-w-[860px]">
          <TableHeader className="bg-surface-sunken">
            <TableRow className="hover:bg-transparent">
              <TableHead scope="col">Feedback</TableHead>
              <TableHead scope="col">Passenger</TableHead>
              <TableHead scope="col">App</TableHead>
              <TableHead scope="col">Received</TableHead>
              <TableHead scope="col">Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {state === "loading" ? (
              <TableSkeletonRows columns={COLUMN_COUNT} rows={4} label="Loading feedback" />
            ) : state === "failed" ? (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <ErrorState
                  className="m-4"
                  title="Could not load feedback"
                  message="An empty list here does not mean that there is no feedback. Check your connection and try again."
                  onRetry={() => refetch()}
                  retrying={isFetching}
                />
              </TableStateRow>
            ) : rows.length === 0 ? (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <EmptyState
                  compact
                  icon={MessageSquare}
                  title="No feedback in this view"
                  description={
                    status === "all"
                      ? "Feedback sent from the passenger app appears here."
                      : "Choose another status to see more feedback."
                  }
                />
              </TableStateRow>
            ) : (
              rows.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="min-w-64 max-w-xl align-top">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold tabular-nums text-muted-foreground">#{item.id}</span>
                      <ToneBadge tone={item.category === "bug" ? "warning" : "neutral"}>
                        {categoryLabels[item.category] ?? item.category}
                      </ToneBadge>
                    </p>
                    <p className="mt-1.5 whitespace-pre-wrap break-words">{item.message}</p>
                  </TableCell>
                  <TableCell className="align-top">
                    <p>{item.reporterName || "Passenger"}</p>
                    <p className="break-all text-xs text-muted-foreground">{item.reporterEmail || "No email address"}</p>
                  </TableCell>
                  <TableCell className="align-top">
                    {platformLabels[item.platform ?? ""] ?? "App not known"}
                    <p className="text-xs text-muted-foreground">{item.appVersion ? `Version ${item.appVersion}` : "Version not known"}</p>
                  </TableCell>
                  <TableCell className="whitespace-nowrap align-top tabular-nums">{dateTime(item.createdAt)}</TableCell>
                  <TableCell className="align-top">
                    <Select value={item.status} onValueChange={(value) => changeStatus(item.id, value)} disabled={update.isPending}>
                      <SelectTrigger className="w-40" aria-label={`Status for feedback ${item.id}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="open">
                          <StatusBadge domain="feedback" status="open" />
                        </SelectItem>
                        <SelectItem value="reviewing">
                          <StatusBadge domain="feedback" status="reviewing" />
                        </SelectItem>
                        <SelectItem value="resolved">
                          <StatusBadge domain="feedback" status="resolved" />
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </SectionCard>
    </div>
  );
}
