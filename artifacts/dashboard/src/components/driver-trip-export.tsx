import { useMemo, useState } from "react"
import { Download, FileDown, Loader2 } from "lucide-react"
import { useToast } from "@/hooks/use-toast"
import { getAccessToken } from "@/lib/session"
import { manilaToday } from "@/lib/shift-checks"
import { downloadFile, saveBlob } from "@/lib/file-download"
import {
  DRIVER_EXPORT_BUTTON_LABEL,
  DRIVER_EXPORT_FORMATS,
  DRIVER_EXPORT_PERIODS,
  checkDriverExportRange,
  driverExportErrorMessage,
  driverExportFallbackFilename,
  driverExportUrl,
  type DriverExportFormat,
  type DriverExportPeriod,
} from "@/lib/driver-trip-export"
import { Button } from "@/components/ui/button"
import { SectionCard } from "@/components/section-card"
import { FilterChips } from "@/components/filter-chips"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

const API_BASE_URL = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "")

/**
 * "Export this driver's trips" (Part 19, Task 50): the PDF or Excel file the
 * driver can download in their app, here also with the passengers' ratings,
 * for one driver in the admin's own area. The server scopes and audits it;
 * this only picks the period.
 */
export function DriverTripExport({ driverId }: { driverId: string }) {
  const { toast } = useToast()
  const [period, setPeriod] = useState<DriverExportPeriod>("this-month")
  const [format, setFormat] = useState<DriverExportFormat>("pdf")
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  // One download at a time: a double click must not use up the rate limit.
  const [busy, setBusy] = useState(false)

  const today = manilaToday()
  const check = useMemo(() => checkDriverExportRange(period, { from, to }), [period, from, to])

  const handleDownload = async () => {
    if (busy) return
    if (!check.ok) {
      toast({ title: "Check the dates", description: check.message, variant: "destructive" })
      return
    }
    setBusy(true)
    try {
      const { blob, filename } = await downloadFile({
        url: driverExportUrl(driverId, check.from, check.to, format, API_BASE_URL),
        fallbackFilename: driverExportFallbackFilename(check.from, check.to, format),
        errorMessage: driverExportErrorMessage,
        getToken: getAccessToken,
      })
      saveBlob(blob, filename)
    } catch (err) {
      toast({
        title: "Trip history not downloaded",
        description: err instanceof Error ? err.message : driverExportErrorMessage(null, null),
        variant: "destructive",
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <SectionCard
      title={
        <span className="inline-flex items-center gap-2">
          <FileDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          Trip history export
        </span>
      }
      description="The driver's trips by Manila day, up to 366 days. For C-trike drivers it also has the passengers' ratings. The driver's own file in the app does not have them."
    >
      <div className="space-y-3" data-keeps-page={period !== "this-month" || undefined}>
        <FilterChips<DriverExportPeriod>
          label="Export period"
          size="sm"
          value={period}
          onValueChange={setPeriod}
          options={DRIVER_EXPORT_PERIODS}
        />
        {period === "custom" && (
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label htmlFor="trip-export-from">From</Label>
              <Input
                id="trip-export-from"
                type="date"
                value={from}
                max={to && to <= today ? to : today}
                onChange={(e) => setFrom(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="trip-export-to">To</Label>
              <Input
                id="trip-export-to"
                type="date"
                value={to}
                max={today}
                onChange={(e) => setTo(e.target.value)}
              />
            </div>
          </div>
        )}
        {!check.ok && period === "custom" && (from || to) && (
          <p role="alert" className="text-sm font-medium text-destructive-strong">
            {check.message}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
          <FilterChips<DriverExportFormat>
            label="Export format"
            size="sm"
            value={format}
            onValueChange={setFormat}
            options={DRIVER_EXPORT_FORMATS}
          />
          <Button type="button" size="sm" onClick={handleDownload} disabled={busy || !check.ok}>
            {busy ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="mr-2 h-4 w-4" aria-hidden="true" />
            )}
            {DRIVER_EXPORT_BUTTON_LABEL}
          </Button>
        </div>
      </div>
    </SectionCard>
  )
}
