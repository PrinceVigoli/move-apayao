import { useMemo, useState } from "react"
import { Download, Loader2 } from "lucide-react"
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
import { Card, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

const API_BASE_URL = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "")

/**
 * "Export this driver's trips" (Part 19, Task 50): the same PDF or Excel file
 * the driver can download in their app, for one driver in the admin's own
 * area. The server scopes and audits it; this only picks the period.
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
    <Card>
      <CardContent className="space-y-3 py-4">
        <div>
          <p className="font-semibold">Trip history export</p>
          <p className="text-xs text-muted-foreground">
            The same file the driver can download in their app. Manila days, up to 366 days.
          </p>
        </div>
        <div role="group" aria-label="Export period" className="flex flex-wrap gap-2">
          {DRIVER_EXPORT_PERIODS.map((p) => (
            <Button
              key={p.value}
              type="button"
              size="sm"
              variant={period === p.value ? "default" : "outline"}
              aria-pressed={period === p.value}
              onClick={() => setPeriod(p.value)}
            >
              {p.label}
            </Button>
          ))}
        </div>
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
          <p role="alert" className="text-sm text-destructive">
            {check.message}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Export format" className="flex gap-2">
            {DRIVER_EXPORT_FORMATS.map((f) => (
              <Button
                key={f.value}
                type="button"
                size="sm"
                variant={format === f.value ? "default" : "outline"}
                aria-pressed={format === f.value}
                onClick={() => setFormat(f.value)}
              >
                {f.label}
              </Button>
            ))}
          </div>
          <Button type="button" size="sm" onClick={handleDownload} disabled={busy || !check.ok}>
            {busy ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="mr-2 h-4 w-4" aria-hidden="true" />
            )}
            {DRIVER_EXPORT_BUTTON_LABEL}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
