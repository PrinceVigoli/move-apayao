import { Link } from "wouter"
import {
  getGetEnvironmentalImpactSummaryQueryKey,
  getListEnvironmentalFactorSetsQueryKey,
  useGetEnvironmentalImpactSummary,
  useListEnvironmentalFactorSets,
} from "@workspace/api-client-react"
import { Leaf } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { ESTIMATED_LABEL, factorGaps, factorLabel, impactRows, needsFactorPrompt, unmeasuredNote } from "@/lib/environment"

/**
 * "Environmental impact (estimated)" for the Analytics range. Every figure is
 * labelled estimated. The "Set the environmental factors" prompt shows
 * whenever the current factor set has a gap (or the server reports a missing
 * factor for the period), not only when there is measured km.
 */
export function EnvironmentImpactCard({ startDate, endDate }: { startDate: string; endDate: string }) {
  const params = { from: startDate, to: endDate }
  const summaryQ = useGetEnvironmentalImpactSummary(params, {
    query: { queryKey: getGetEnvironmentalImpactSummaryQueryKey(params) },
  })
  const factorsQ = useListEnvironmentalFactorSets({
    query: { queryKey: getListEnvironmentalFactorSetsQueryKey() },
  })

  const summary = summaryQ.data
  const list = factorsQ.data
  const current = list ? (list.sets.find((s) => s.id === list.currentId) ?? null) : undefined

  // Gaps come from the current set (computed here: the server's missingFactors
  // only covers the selected period), plus anything the server reports.
  const currentGaps = current === undefined ? [] : factorGaps(current?.factors ?? null)
  const prompt = needsFactorPrompt(current === undefined ? undefined : (current?.factors ?? null), summary?.missingFactors)
  const gapNames = Array.from(new Set([...currentGaps, ...(summary?.missingFactors ?? [])]))
  const note = summary ? unmeasuredNote(summary.total.unmeasuredCount) : null

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Leaf className="h-4 w-4 text-primary" aria-hidden="true" />
          Environmental impact (estimated)
        </CardTitle>
        <CardDescription>
          {startDate} to {endDate}, Manila time. {ESTIMATED_LABEL}.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {summaryQ.isLoading ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-14 w-full" />
            ))}
          </div>
        ) : summaryQ.isError || !summary ? (
          <p className="text-sm text-destructive">The estimated impact could not be loaded.</p>
        ) : (
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            {impactRows(summary.total).map((row) => (
              <div key={row.key}>
                <dt className="text-sm text-muted-foreground">{row.label}</dt>
                <dd className="text-xl font-bold tabular-nums">{row.value}</dd>
              </div>
            ))}
          </dl>
        )}

        {prompt && !summaryQ.isLoading && (
          <div role="status" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            <p className="font-medium">
              <Link href="/environment" className="underline underline-offset-2">
                Set the environmental factors
              </Link>{" "}
              to see estimates
            </p>
            {gapNames.length > 0 && (
              <p className="mt-1">Still missing: {gapNames.map(factorLabel).join("; ")}.</p>
            )}
          </div>
        )}

        {note && <p className="text-sm text-muted-foreground">{note}</p>}
        <p className="text-xs text-muted-foreground">
          Km counts measured distance only, so it can be lower than the trip totals elsewhere on this page. Figures
          use the factor set in effect on each day.
        </p>
      </CardContent>
    </Card>
  )
}
