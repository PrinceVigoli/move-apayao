import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getListFeedbackQueryKey,
  useListFeedback,
  useUpdateFeedback,
  type ListFeedbackParams,
} from "@workspace/api-client-react";
import { ChevronLeft, ChevronRight, MessageSquare, RefreshCw } from "lucide-react";
import { useAddressChoices } from "@/hooks/use-address-choices";
import { useListState } from "@/hooks/use-list-state";
import { useToast } from "@/hooks/use-toast";
import { readAgain } from "@/lib/change-loaded";
import { dateTime } from "@/lib/dates";
import { failedTitle, requestErrorText } from "@/lib/request-error";
import { WAITS_POLL_MS, askWaitsAgain } from "@/lib/waits-query";
import { Button } from "@/components/ui/button";
import { SelectItem } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/page-header"
import { navIcon } from "@/components/nav-icons";
import { SectionCard } from "@/components/section-card";
import { FilterChips } from "@/components/filter-chips";
import { StatusBadge, ToneBadge } from "@/components/status-badge";
import { StatusSelect } from "@/components/status-select";
import { EmptyState, ErrorState, NotUpToDate, TableSkeletonRows, TableStateRow } from "@/components/query-state";
import { WaitsBox, useWaiting } from "@/components/waits-box";

const PAGE_SIZE = 50;
const COLUMN_COUNT = 5;

/** What the address can say, as in "/feedback?status=open". */
const CHOICES = { status: ["all", "open", "reviewing", "resolved"] } as const;
type StatusFilter = (typeof CHOICES.status)[number];

const categoryLabels: Record<string, string> = { bug: "App bug", suggestion: "Suggestion", other: "Other feedback" };
const platformLabels: Record<string, string> = { android: "Android", ios: "iPhone", web: "Website" };

const STATUS_OPTIONS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "open", label: "Open" },
  { value: "reviewing", label: "Reviewing" },
  { value: "resolved", label: "Resolved" },
];

const STATUS_FILTER = "Feedback status";
const statusChoiceId = (id: number) => `feedback-${id}-status`;

const focusStatusFilter = () =>
  document.querySelector<HTMLElement>(`[aria-label="${STATUS_FILTER}"] [data-state="on"]`)?.focus();

export default function Feedback() {
  const [{ status }, choose] = useAddressChoices(CHOICES);
  const [offset, setOffset] = useState(0);
  const [problem, setProblem] = useState<{ title: string; message: string } | null>(null);
  const waiting = useWaiting("/feedback");
  const { toast } = useToast();
  const client = useQueryClient();

  const turnTo = (first: number) => {
    setOffset(first);
    setProblem(null);
  };

  // The page number belongs to the choice, and a choice also comes from the menu or from Back.
  const [chosen, setChosen] = useState(status);
  if (chosen !== status) {
    setChosen(status);
    turnTo(0);
  }

  const params: ListFeedbackParams = {
    limit: PAGE_SIZE,
    offset,
    status: status === "all" ? undefined : status,
  };
  const list = useListFeedback(params, {
    // As often as the number in the menu, so that both say the same.
    query: { queryKey: getListFeedbackQueryKey(params), refetchInterval: WAITS_POLL_MS },
  });
  const { data, isFetching, refetch } = list;
  const rows = data?.feedback ?? [];
  /** Every open message is in this list, so it can be compared with the number in the menu. */
  const holdsAllOpen = ["all", "open"].includes(status) && offset === 0 && rows.length < PAGE_SIZE;
  const state = useListState(list, {
    part: "feedback",
    counted: holdsAllOpen ? rows.filter((item) => item.status === "open").length : null,
    shown: rows.length,
  });
  const update = useUpdateFeedback({
    mutation: {
      // Also after an error: a change without an answer may be saved.
      onSettled: () => {
        readAgain(client, { queryKey: getListFeedbackQueryKey() });
        askWaitsAgain(client);
      },
    },
  });

  // The answer to a change can come after another choice.
  const statusNow = useRef(status);
  statusNow.current = status;

  const changeStatus = (id: number, value: string) => {
    if (value !== "open" && value !== "reviewing" && value !== "resolved") return;
    setProblem(null);
    update.mutate(
      { id, data: { status: value } },
      {
        onSuccess: () => {
          if (statusNow.current === "all" || statusNow.current === value) return;
          const { label } = STATUS_OPTIONS.find((option) => option.value === value)!;
          toast({ title: `The message stands under "${label}" now.` });
          // The keyboard goes with the row, unless it is somewhere else by now.
          const active = document.activeElement;
          if (!active || active === document.body || active.id === statusChoiceId(id)) focusStatusFilter();
        },
        onError: (error) =>
          setProblem({
            title: failedTitle(error, "Status not changed", "the status was changed"),
            message: requestErrorText(error),
          }),
      },
    );
  };

  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const canGoNext = rows.length >= PAGE_SIZE;

  return (
    <div className="space-y-6">
      <PageHeader
        title="App feedback"
        icon={navIcon("/feedback")}
        description="Review app bugs and suggestions from passengers and follow up on reported problems."
        meta={["Newest first", `${PAGE_SIZE} per page`]}
      />

      {status !== "open" && <WaitsBox waiting={waiting} href="/feedback?status=open" action="Read" />}

      <SectionCard
        title="Feedback inbox"
        description={
          status === "open" &&
          rows.length > 0 &&
          'When you have read a message, choose "Resolved". Then it no longer waits on the first page.'
        }
        flush
        actions={
          <>
            <FilterChips<StatusFilter>
              label={STATUS_FILTER}
              size="sm"
              value={status}
              onValueChange={(value) => choose({ status: value })}
              options={STATUS_OPTIONS}
            />
            <Button variant="outline" size="sm" className="h-11 sm:h-9" onClick={() => refetch()} disabled={isFetching}>
              <RefreshCw className={`mr-2 h-4 w-4 ${isFetching ? "motion-safe:animate-spin" : ""}`} aria-hidden="true" />
              Refresh
            </Button>
          </>
        }
        footer={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>
              Page {page}
              {rows.length > 0 ? ` · ${rows.length} ${rows.length === 1 ? "item" : "items"} on this page` : ""}
            </span>
            <nav aria-label="Feedback pages" className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-11 bg-card sm:h-8"
                disabled={offset === 0 || state === "loading"}
                onClick={() => turnTo(Math.max(0, offset - PAGE_SIZE))}
              >
                <ChevronLeft className="mr-1 h-4 w-4" aria-hidden="true" />
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-11 bg-card sm:h-8"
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
          <div className="border-b p-4" data-keeps-page>
            <ErrorState compact {...problem} />
          </div>
        )}
        {state !== "failed" && <NotUpToDate query={list} className="m-4" />}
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
                  title={
                    offset > 0
                      ? "No messages on this page"
                      : status === "open"
                        ? "No new messages"
                        : "No feedback in this view"
                  }
                  description={
                    offset > 0
                      ? 'Press "Previous" to go back.'
                      : status === "all"
                        ? "Feedback sent from the passenger app appears here."
                        : status !== "open" && "Choose another status to see more feedback."
                  }
                  action={
                    offset === 0 &&
                    status === "open" && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-11 sm:h-9"
                        onClick={() => {
                          choose({ status: "all" });
                          // This button goes, and the keyboard would go with it. "All" is pressed in a moment.
                          requestAnimationFrame(focusStatusFilter);
                        }}
                      >
                        Show all messages
                      </Button>
                    )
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
                    <StatusSelect
                      id={statusChoiceId(item.id)}
                      label={`Status for feedback ${item.id}`}
                      value={item.status}
                      saving={update.isPending}
                      onChoose={(value) => changeStatus(item.id, value)}
                      className="h-11 w-40 sm:h-10"
                    >
                      <SelectItem value="open">
                        <StatusBadge domain="feedback" status="open" />
                      </SelectItem>
                      <SelectItem value="reviewing">
                        <StatusBadge domain="feedback" status="reviewing" />
                      </SelectItem>
                      <SelectItem value="resolved">
                        <StatusBadge domain="feedback" status="resolved" />
                      </SelectItem>
                    </StatusSelect>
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
