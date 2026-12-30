import { Link } from "wouter"
import { getGetEnvironmentalImpactSummaryQueryKey, useGetEnvironmentalImpactSummary } from "@workspace/api-client-react"
import { Info, Leaf } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { SectionCard } from "@/components/section-card"
import { ErrorState } from "@/components/query-state"
import { day } from "@/lib/dates"
import { ESTIMATED_LABEL, etrikeCutoverNotes, factorLabel, impactRows, needsFactorPrompt, noClassNote, unmeasuredNote } from "@/lib/environment"

/**
 * "Environmental impact (estimated)" for the Analytics range. Every figure is
 * labelled estimated. The "Set the environmental factors" prompt shows
 * whenever the server reports gaps in the applied factor sets (`factorGaps`),
 * not only when there is measured km.
 */
export function EnvironmentImpactCard({ startDate, endDate }: { startDate: string; endDate: string }) {
  const params = { from: startDate, to: endDate }
  const summaryQ = useGetEnvironmentalImpactSummary(params, {
    query: { queryKey: getGetEnvironmentalImpactSummaryQueryKey(params) },
  })
  const summary = summaryQ.data
  const prompt = needsFactorPrompt(summary)
  const gapNames = Array.from(new Set([...(summary?.factorGaps ?? []), ...(summary?.missingFactors ?? [])]))
  const noClass = summary ? noClassNote(summary.noClassCount) : null
  const note = summary ? unmeasuredNote(summary.total.unmeasuredCount) : null

  return (
    <SectionCard
      title={
        <span className="flex items-center gap-2">
          <Leaf className="h-4 w-4 text-success" aria-hidden="true" />
          Environmental impact (estimated)
        </span>
      }
      description={
        <>
          {day(startDate)} to {day(endDate)}, Manila time. {ESTIMATED_LABEL}. {etrikeCutoverNotes(summary?.etrikeGpsKmFrom ?? null).distance}
        </>
      }
    >
      <div className="space-y-4">
        {summaryQ.isLoading ? (
          <div role="status" className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <span className="sr-only">Loading the estimated impact…</span>
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-16 w-full rounded-lg" aria-hidden="true" />
            ))}
          </div>
        ) : summaryQ.isError || !summary ? (
          <ErrorState
            compact
            title="The estimated impact could not be loaded"
            message="The rest of this page still works."
            onRetry={() => summaryQ.refetch()}
            retrying={summaryQ.isFetching}
          />
        ) : (
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {impactRows(summary.total).map((row) => (
              <div key={row.key} className="rounded-lg border bg-surface-sunken/60 px-3 py-2.5">
                <dt className="text-xs font-medium text-muted-foreground">{row.label}</dt>
                <dd className="mt-0.5 text-xl font-bold tabular-nums tracking-tight">{row.value}</dd>
              </div>
            ))}
          </dl>
        )}

        {prompt && !summaryQ.isLoading && (
          <div role="status" className="flex gap-3 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            <div className="min-w-0">
              <p className="font-medium text-foreground">
                <Link
                  href="/environment"
                  className="text-warning underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                >
                  Set the environmental factors
                </Link>{" "}
                to see estimates
              </p>
              {gapNames.length > 0 && (
                <p className="mt-1 text-foreground/80">Still missing: {gapNames.map(factorLabel).join("; ")}.</p>
              )}
            </div>
          </div>
        )}

        {(note || noClass) && (
          <div className="space-y-1 text-sm text-muted-foreground">
            {note && <p>{note}</p>}
            {noClass && <p>{noClass}</p>}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Km counts measured distance only, so it can be lower than the ride totals elsewhere on this page. Figures
          use the factor set in effect on each day.
        </p>
      </div>
    </SectionCard>
  )
}
