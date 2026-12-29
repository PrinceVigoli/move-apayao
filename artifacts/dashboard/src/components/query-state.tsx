import * as React from "react"
import { AlertTriangle, Inbox, Loader2, RefreshCw } from "lucide-react"
import { timeWords } from "@/lib/dates"
import { loadState, type LoadLike } from "@/lib/load-state"
import { cn } from "@/lib/utils"
import { Button } from "./ui/button"
import { Skeleton } from "./ui/skeleton"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "./ui/empty"
import { TableCell, TableRow } from "./ui/table"

/*
 * One look for loading, empty and error states on every page. Rules:
 * - Loading never shows zeros: skeletons, with role="status" for screen readers.
 * - A failed load never reads as "nothing here": ErrorState, with "Try again"
 *   calling the query's own refetch (the same request, nothing new).
 * - Empty says what is missing and, when there is one, what to do next.
 */

export interface LoadingStateProps {
  /** Read by screen readers, e.g. "Loading trips". */
  label?: string
  /** "rows" for lists and tables, "block" for a chart or map area. */
  variant?: "rows" | "block"
  /** Number of skeleton rows (rows variant). */
  rows?: number
  className?: string
}

export function LoadingState({ label = "Loading", variant = "rows", rows = 4, className }: LoadingStateProps) {
  return (
    <div role="status" aria-live="polite" className={cn("w-full", className)}>
      <span className="sr-only">{label}…</span>
      {variant === "block" ? (
        <Skeleton className="h-full min-h-[12rem] w-full" />
      ) : (
        <div className="space-y-2.5" aria-hidden="true">
          {Array.from({ length: rows }, (_, index) => (
            <Skeleton key={index} className={cn("h-10 w-full", index === rows - 1 && rows > 1 && "w-2/3")} />
          ))}
        </div>
      )}
    </div>
  )
}

export interface EmptyStateProps {
  icon?: React.ElementType
  title: React.ReactNode
  description?: React.ReactNode
  /** e.g. a Button to clear filters or add the first item. */
  action?: React.ReactNode
  /** Less padding, for inside a card or a table row. */
  compact?: boolean
  className?: string
}

export function EmptyState({ icon: Icon = Inbox, title, description, action, compact = false, className }: EmptyStateProps) {
  return (
    <Empty className={cn(compact ? "gap-3 p-4 md:p-6" : "gap-4 p-6 md:p-10", className)}>
      <EmptyHeader>
        <EmptyMedia variant="icon" className="bg-muted text-muted-foreground">
          <Icon aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle className="text-base font-semibold">{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  )
}

export interface ErrorStateProps {
  /** Short heading. Default: "Couldn't load this". */
  title?: React.ReactNode
  /** What failed and what still works, in plain words. */
  message?: React.ReactNode
  /** The query's refetch; shows a "Try again" button when given. */
  onRetry?: () => unknown
  /** Show the retry button as busy (pass the query's isFetching). */
  retrying?: boolean
  compact?: boolean
  className?: string
}

export function ErrorState({
  title = "Couldn't load this",
  message = "Check your connection and try again.",
  onRetry,
  retrying = false,
  compact = false,
  className,
}: ErrorStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col gap-3 rounded-lg border border-destructive/30 bg-destructive/5 text-sm sm:flex-row sm:items-start",
        compact ? "p-3" : "p-4",
        className,
      )}
    >
      <AlertTriangle className="h-5 w-5 shrink-0 text-destructive-strong" aria-hidden="true" />
      {/* Without the button: a screen reader reads all of it again when a word in it changes. */}
      <div role="alert" className="min-w-0 flex-1 space-y-1">
        <p className="font-semibold text-destructive-strong">{title}</p>
        {message && <div className="text-foreground/80">{message}</div>}
      </div>
      {onRetry && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-11 shrink-0 self-start bg-card sm:h-9"
          onClick={() => void onRetry()}
          disabled={retrying}
        >
          {retrying ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />
          )}
          {retrying ? "Retrying…" : "Try again"}
        </Button>
      )}
    </div>
  )
}

/**
 * Stands above a list whose newest reading did not work. The old list stays:
 * names and phone numbers are needed most when the internet is gone.
 */
export function NotUpToDate({
  query,
  title = "The list is not up to date",
  keepsTrying = true,
  message = `What you see is from ${timeWords(new Date(query.dataUpdatedAt), new Date())}.${keepsTrying ? " The page keeps trying." : ""}`,
  className,
}: {
  /** The result of the query hook. */
  query: LoadLike & { dataUpdatedAt: number; isFetching: boolean; refetch: () => unknown }
  title?: string
  /** False for a reading that is noted on the server: only the button asks again. */
  keepsTrying?: boolean
  /** In place of the time from which the list is. */
  message?: string
  className?: string
}) {
  if (loadState(query) !== "old") return null
  return (
    <ErrorState
      compact
      className={className}
      title={title}
      message={message}
      onRetry={() => query.refetch()}
      retrying={query.isFetching}
    />
  )
}

/**
 * A table row spanning every column, for an empty, error or note message. On a
 * phone the table is wider than the screen: the message stays in the part that
 * is seen (the screen without the page's and the card's edges).
 */
export function TableStateRow({
  colSpan,
  children,
  className,
}: {
  colSpan: number
  children: React.ReactNode
  className?: string
}) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell colSpan={colSpan} className={cn("p-0", className)}>
        <div className="sticky left-0 w-[min(100%,calc(100vw-2.125rem))]">{children}</div>
      </TableCell>
    </TableRow>
  )
}

/**
 * Skeleton rows that match the table's column count, so the layout does not
 * jump when data arrives. Rendered inside <TableBody>.
 */
export function TableSkeletonRows({
  columns,
  rows = 5,
  label = "Loading",
}: {
  columns: number
  rows?: number
  label?: string
}) {
  return (
    <>
      {Array.from({ length: rows }, (_, rowIndex) => (
        <TableRow key={rowIndex} className="hover:bg-transparent" aria-hidden={rowIndex > 0 ? true : undefined}>
          {Array.from({ length: columns }, (_, columnIndex) => (
            <TableCell key={columnIndex}>
              {rowIndex === 0 && columnIndex === 0 && (
                <span role="status" className="sr-only">
                  {label}…
                </span>
              )}
              <Skeleton className={cn("h-4", columnIndex === 0 ? "w-3/4" : "w-1/2")} />
            </TableCell>
          ))}
        </TableRow>
      ))}
    </>
  )
}

/** The shell's fallback while a page's code loads. Keeps the chrome visible. */
export function PageLoading() {
  return (
    <div role="status" className="space-y-6">
      <span className="sr-only">Loading page…</span>
      <div className="space-y-2" aria-hidden="true">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-hidden="true">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-28 w-full rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-72 w-full rounded-xl" aria-hidden="true" />
    </div>
  )
}

/** Full-screen loading (session check, sign-in page code). */
export function FullScreenLoading({ label = "Loading MOVE Apayao" }: { label?: string }) {
  return (
    <div role="status" className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background">
      <div
        className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary text-lg font-bold text-primary-foreground shadow-sm"
        aria-hidden="true"
      >
        M
      </div>
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        <span>{label}…</span>
      </div>
    </div>
  )
}
