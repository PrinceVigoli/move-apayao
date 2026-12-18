import { useMemo, useState } from "react"
import { FileDown, FileSpreadsheet, FileText, Loader2, MapPinned } from "lucide-react"
import { useToast } from "@/hooks/use-toast"
import { useAuth } from "@/lib/auth-context"
import { getAccessToken } from "@/lib/session"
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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { cn } from "@/lib/utils"

const API_BASE_URL = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "")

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
        title: "Report not downloaded",
        description: err instanceof Error ? err.message : reportErrorMessage(null, null),
        variant: "destructive",
      })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Reports</h1>
        <p className="text-muted-foreground mt-1">
          Download period reports as an Excel workbook or a printable PDF summary. Dates are Manila days.
        </p>
        <p className="mt-2 flex items-start gap-2 text-sm" data-testid="report-scope">
          <MapPinned className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <span>{reportScopeLine(user)}</span>
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Period</CardTitle>
          <CardDescription>
            {range.check.ok
              ? `${range.check.from} to ${range.check.to}`
              : preset === "custom" && !customFrom && !customTo
                ? "Pick a start and an end date."
                : range.check.message}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Report period">
            {RANGE_PRESETS.map((p) => (
              <Button
                key={p.value}
                type="button"
                size="sm"
                variant={preset === p.value ? "default" : "outline"}
                aria-pressed={preset === p.value}
                onClick={() => setPreset(p.value)}
              >
                {p.label}
              </Button>
            ))}
          </div>
          {preset === "custom" && (
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1">
                <Label htmlFor="report-from">From</Label>
                <Input
                  id="report-from"
                  type="date"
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
                  value={customTo}
                  min={customFrom || undefined}
                  max={today}
                  onChange={(e) => setCustomTo(e.target.value)}
                />
              </div>
              <p className="pb-2 text-xs text-muted-foreground">At most 366 days.</p>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        {reports.map((report) => (
          <Card key={report.key}>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <FileDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                {report.title}
              </CardTitle>
              <CardDescription>{report.description}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {(
                [
                  { format: "xlsx", label: "Download Excel", Icon: FileSpreadsheet },
                  { format: "pdf", label: "Download PDF", Icon: FileText },
                ] as const
              ).map(({ format, label, Icon }) => {
                const running = busy === `${report.key}:${format}`
                return (
                  <Button
                    key={format}
                    type="button"
                    variant="outline"
                    className={cn("gap-2")}
                    disabled={busy !== null || !range.check.ok}
                    aria-busy={running}
                    onClick={() => handleDownload(report.key, format)}
                  >
                    {running ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    )}
                    {label}
                  </Button>
                )
              })}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  )
}
