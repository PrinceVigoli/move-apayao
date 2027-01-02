import { useMemo, useState } from "react"
import { CalendarRange, FileBarChart, FileDown, FileSpreadsheet, FileText, Loader2, MapPinned } from "lucide-react"
import { useToast } from "@/hooks/use-toast"
import { useAuth } from "@/lib/auth-context"
import { getAccessToken } from "@/lib/session"
import { day } from "@/lib/dates"
import { downloadFile, saveBlob } from "@/lib/file-download"
import { manilaToday } from "@/lib/shift-checks"
import {
  RANGE_PRESETS,
  fallbackFilename,
  presetRange,
  reportErrorMessage,
  reportScopeLine,
  reportUrl,
  validateReportRange,
  visibleReports,
  type RangePreset,
  type ReportFormat,
  type ReportKey,
} from "@/lib/reports"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { PageHeader } from "@/components/page-header"
import { SectionCard } from "@/components/section-card"
import { FilterChips } from "@/components/filter-chips"
import { cn } from "@/lib/utils"

const API_BASE_URL = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "")

const FORMATS = [
  { format: "xlsx", label: "Download Excel", short: "Excel", Icon: FileSpreadsheet },
  { format: "pdf", label: "Download PDF", short: "PDF", Icon: FileText },
] as const

/** Fetches the file with the admin's token and returns it with the server's filename. */
function downloadReport(
  report: ReportKey,
  from: string,
  to: string,
  format: ReportFormat,
  municipality: string | null,
) {
  return downloadFile({
    url: reportUrl(report, from, to, format, API_BASE_URL),
    fallbackFilename: fallbackFilename(report, from, to, format, municipality),
    errorMessage: reportErrorMessage,
    getToken: getAccessToken,
  })
}

export default function Reports() {
  const { toast } = useToast()
  const { user } = useAuth()
  // Part 14: the server scopes a municipal admin's reports to their town; the page only says so.
  const municipality = user?.role === "municipal_admin" ? (user.municipality ?? null) : null
  // Wellness statistics only for wellness viewers; the server re-checks (403).
  const reports = visibleReports(user)
  const [preset, setPreset] = useState<RangePreset>("this-month")
  const [customFrom, setCustomFrom] = useState("")
  const [customTo, setCustomTo] = useState("")
  // One download at a time: a double click must not use up the per-minute limit.
  const [busy, setBusy] = useState<string | null>(null)

  const today = manilaToday()
  const range = useMemo(() => {
    const dates = preset === "custom" ? { from: customFrom, to: customTo } : presetRange(preset)
    return { dates, check: validateReportRange(dates.from, dates.to) }
  }, [preset, customFrom, customTo])

  const handleDownload = async (report: ReportKey, format: ReportFormat) => {
    if (busy) return
    if (!range.check.ok) {
      toast({ title: "Check the dates", description: range.check.message, variant: "destructive" })
      return
    }
    setBusy(`${report}:${format}`)
    try {
      const { blob, filename } = await downloadReport(report, range.check.from, range.check.to, format, municipality)
      saveBlob(blob, filename)
    } catch (err) {
      toast({
        title: "File not downloaded",
        description: err instanceof Error ? err.message : reportErrorMessage(null, null),
        variant: "destructive",
      })
    } finally {
      setBusy(null)
    }
  }

  const awaitingCustomDates = preset === "custom" && !customFrom && !customTo
  const periodLine = range.check.ok
    ? `${day(range.check.from)} to ${day(range.check.to)}`
    : awaitingCustomDates
      ? "Pick a start and an end date."
      : range.check.message

  // "Preparing Trips summary (Excel)…" while a download runs; read out politely.
  const busyReport = busy ? reports.find((r) => busy.startsWith(`${r.key}:`)) : undefined
  const busyFormat = busy ? FORMATS.find((f) => busy.endsWith(`:${f.format}`)) : undefined

  return (
    <div className="space-y-6">
      <PageHeader
        title={user?.role === "municipal_admin" ? "Files to download" : "Files for DOST"}
        icon={FileDown}
        description="Excel and PDF files with the numbers of a period."
        meta="Dates are Manila days"
      />

      <p
        className="flex items-start gap-2 rounded-lg border bg-surface-sunken px-3 py-2.5 text-sm"
        data-testid="report-scope"
      >
        <MapPinned className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span>{reportScopeLine(user)}</span>
      </p>

      <SectionCard
        title="Period"
        description="Every file below is for this period."
      >
        <div className="space-y-4" data-keeps-page={preset !== "this-month" || undefined}>
          <FilterChips<RangePreset>
            label="Period of the files"
            value={preset}
            onValueChange={setPreset}
            options={RANGE_PRESETS}
          />
          {preset === "custom" && (
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1">
                <Label htmlFor="report-from">From</Label>
                <Input
                  id="report-from"
                  type="date"
                  className="w-44"
                  value={customFrom}
                  max={customTo && customTo <= today ? customTo : today}
                  onChange={(e) => setCustomFrom(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="report-to">To</Label>
                <Input
                  id="report-to"
                  type="date"
                  className="w-44"
                  value={customTo}
                  min={customFrom || undefined}
                  max={today}
                  onChange={(e) => setCustomTo(e.target.value)}
                />
              </div>
              <p className="pb-2 text-xs text-muted-foreground">At most 366 days.</p>
            </div>
          )}
          <p
            className={cn(
              "flex items-center gap-2 text-sm",
              range.check.ok
                ? "font-medium text-foreground"
                : awaitingCustomDates
                  ? "text-muted-foreground"
                  : "font-medium text-destructive-strong",
            )}
          >
            <CalendarRange className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{periodLine}</span>
          </p>
        </div>
      </SectionCard>

      <p role="status" aria-live="polite" className={cn("text-sm text-muted-foreground", !busy && "sr-only")}>
        {busy && busyReport
          ? `Preparing ${busyReport.title} (${busyFormat?.short ?? "file"})… Other downloads wait until it finishes.`
          : ""}
      </p>

      <div className="grid gap-4 md:grid-cols-2">
        {reports.map((report) => (
          <SectionCard
            key={report.key}
            title={
              <span className="flex items-center gap-2">
                <FileBarChart className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                {report.title}
              </span>
            }
            description={report.description}
            className="flex flex-col"
            contentClassName="mt-auto"
          >
            <div className="flex flex-wrap gap-2">
              {FORMATS.map(({ format, label, Icon }) => {
                const running = busy === `${report.key}:${format}`
                return (
                  <Button
                    key={format}
                    type="button"
                    variant="outline"
                    className="gap-2"
                    disabled={busy !== null || !range.check.ok}
                    aria-busy={running}
                    aria-label={`${report.title}: ${label.toLowerCase()}`}
                    onClick={() => handleDownload(report.key, format)}
                  >
                    {running ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    )}
                    {running ? "Preparing…" : label}
                  </Button>
                )
              })}
            </div>
          </SectionCard>
        ))}
      </div>
    </div>
  )
}
