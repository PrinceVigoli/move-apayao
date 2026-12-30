import { useEffect, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { ChevronUp, Info, Leaf, Plus } from "lucide-react"
import {
  getListEnvironmentalFactorSetsQueryKey,
  useCreateEnvironmentalFactorSet,
  useListEnvironmentalFactorSets,
  type EnvironmentalFactorSet,
} from "@workspace/api-client-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { PageHeader } from "@/components/page-header"
import { SectionCard } from "@/components/section-card"
import { EmptyState, ErrorState, LoadingState } from "@/components/query-state"
import { ToneBadge } from "@/components/status-badge"
import { Textarea } from "@/components/ui/textarea"
import { useToast } from "@/hooks/use-toast"
import { manilaDate } from "@/lib/cancellation"
import { day } from "@/lib/dates"
import { failedTitle } from "@/lib/request-error"
import {
  CLASS_LABEL,
  ESTIMATED_LABEL,
  FACTOR_MAX,
  FUELS,
  FUEL_LABEL,
  SERVICE_CLASSES,
  SOURCE_NOTE_MAX,
  factorGaps,
  factorLabel,
  fieldId,
  formatFactor,
  initialForm,
  isPastEffectiveDate,
  keepTyped,
  saveErrorMessage,
  validateFactorForm,
  type FactorFormState,
  type FormErrors,
  type ServiceClass,
} from "@/lib/environment"

const SELECT_CLASS =
  "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"

function fuelText(fuel: string | null | undefined) {
  return fuel === "gasoline" || fuel === "diesel" ? FUEL_LABEL[fuel] : "Not set"
}

function CurrentSet({ set }: { set: EnvironmentalFactorSet }) {
  const gaps = factorGaps(set.factors)
  return (
    <SectionCard
      title="Current factor set"
      description={
        <>
          In effect since {day(set.effectiveFrom)}. Source: {set.sourceNote}
        </>
      }
      actions={<ToneBadge tone="success" dot>In effect</ToneBadge>}
    >
      <div className="space-y-4">
        {gaps.length > 0 && (
          <WarningNote title="Estimates are incomplete">
            Not set yet: {gaps.map(factorLabel).join("; ")}. Anything that needs these shows "Not available" and is
            never counted as 0.
          </WarningNote>
        )}
        <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader className="bg-surface-sunken">
            <TableRow>
              <TableHead>Class</TableHead>
              <TableHead className="text-right">kWh per km</TableHead>
              <TableHead>Baseline fuel</TableHead>
              <TableHead className="text-right">Baseline L per km</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {SERVICE_CLASSES.map((cls) => {
              const c = set.factors.classes[cls]
              return (
                <TableRow key={cls}>
                  <TableCell className="font-medium">{CLASS_LABEL[cls]}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatFactor(c.kwhPerKm)}</TableCell>
                  <TableCell>{fuelText(c.baselineFuel)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatFactor(c.baselineLitresPerKm)}</TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
        </div>
        <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
          <FactorFigure label="Gasoline emission (kg CO₂ per L)" value={formatFactor(set.factors.fuelEmissionKgPerLitre.gasoline)} />
          <FactorFigure label="Diesel emission (kg CO₂ per L)" value={formatFactor(set.factors.fuelEmissionKgPerLitre.diesel)} />
          <FactorFigure label="Grid emission (kg CO₂ per kWh)" value={formatFactor(set.factors.gridEmissionKgPerKwh)} />
        </dl>
      </div>
    </SectionCard>
  )
}

function FactorFigure({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border bg-surface-sunken/60 px-3 py-2.5">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-lg font-semibold tabular-nums">{value}</dd>
    </div>
  )
}

/** A warning-toned note (token colours), read in place rather than announced. */
function WarningNote({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <div role="note" className="flex gap-3 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm">
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
      <div className="min-w-0 space-y-1">
        {title && <p className="font-medium text-foreground">{title}</p>}
        <div className="text-foreground/80">{children}</div>
      </div>
    </div>
  )
}

function History({ sets, currentId }: { sets: EnvironmentalFactorSet[]; currentId: number | null }) {
  return (
    <SectionCard
      flush
      title="History"
      description="Newest first. A day is calculated with the set in effect on that day. A past set is never edited; add a new one instead."
      footer={`${sets.length} factor ${sets.length === 1 ? "set" : "sets"}`}
    >
      <div className="overflow-x-auto">
        <Table>
          <TableHeader className="bg-surface-sunken">
            <TableRow>
              <TableHead>Effective from</TableHead>
              <TableHead>Source note</TableHead>
              <TableHead>Entered by</TableHead>
              <TableHead>Entered on</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sets.map((s) => (
              <TableRow key={s.id}>
                <TableCell className="whitespace-nowrap align-top font-medium">
                  <span className="inline-flex items-center gap-2">
                    {day(s.effectiveFrom)}
                    {s.id === currentId && <ToneBadge tone="success">Current</ToneBadge>}
                  </span>
                </TableCell>
                <TableCell className="max-w-md whitespace-pre-wrap break-words align-top">{s.sourceNote}</TableCell>
                <TableCell className="align-top">
                  {s.createdByName ?? <span className="text-muted-foreground">Came with the system</span>}
                </TableCell>
                <TableCell className="whitespace-nowrap align-top tabular-nums">{day(s.createdAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </SectionCard>
  )
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null
  return (
    <p id={`${id}-error`} className="text-sm font-medium text-destructive-strong">
      {message}
    </p>
  )
}

function NumberField({
  name,
  label,
  help,
  value,
  max,
  error,
  onChange,
}: {
  name: string
  label: string
  help?: string
  value: string
  max: number
  error?: string
  onChange: (v: string) => void
}) {
  const id = fieldId(name)
  const describedBy = [help ? `${id}-help` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={value}
        placeholder="Not set"
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        onChange={(e) => onChange(e.target.value)}
      />
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        {help ? `${help} ` : ""}0 to {max}. Leave blank if not known yet.
      </p>
      <FieldError id={id} message={error} />
    </div>
  )
}

function AddFactorSet({
  today,
  current,
  onHide,
}: {
  today: string
  current: EnvironmentalFactorSet | null
  onHide?: () => void
}) {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const create = useCreateEnvironmentalFactorSet()
  const [form, setForm] = useState<FactorFormState>(() => initialForm(today, current?.factors))
  const [errors, setErrors] = useState<FormErrors>({})
  // Single flight: a second click or Enter before the first request settles is ignored.
  const inFlight = useRef(false)
  // What the form started from, and since when that set is in effect.
  const start = useRef({ from: current?.effectiveFrom ?? "", form })

  // Another set can be in effect by now.
  useEffect(() => {
    const before = start.current.form
    const next = initialForm(today, current?.factors)
    start.current = { from: current?.effectiveFrom ?? "", form: next }
    setForm((form) => keepTyped(form, before, next))
  }, [today, current])

  const past = isPastEffectiveDate(form.effectiveFrom, today)
  const pending = create.isPending

  const setClass = (cls: ServiceClass, patch: Partial<FactorFormState["classes"][ServiceClass]>) =>
    setForm((f) => ({ ...f, classes: { ...f.classes, [cls]: { ...f.classes[cls], ...patch } } }))

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    if (inFlight.current) return
    const result = validateFactorForm(form, today)
    if (!result.ok) {
      setErrors(result.errors)
      // Move focus to the first invalid field so keyboard and screen-reader users land on it.
      const first = Object.keys(result.errors)[0]
      requestAnimationFrame(() => document.getElementById(fieldId(first))?.focus())
      return
    }
    setErrors({})
    inFlight.current = true
    create.mutate(
      { data: result.body },
      {
        onSuccess: (res) => {
          void queryClient.invalidateQueries({ queryKey: getListEnvironmentalFactorSetsQueryKey() })
          void queryClient.invalidateQueries({ queryKey: ["/api/admin/environment/summary"] })
          // The next one starts from this set if it is in effect now. The list says so only when it was read again.
          const { effectiveFrom: from, factors } = res.set
          if (from <= today && from > start.current.from) start.current = { from, form: initialForm(today, factors) }
          setForm(start.current.form)
          toast({
            title: result.isCorrection ? "Correction saved" : "Factor set added",
            description: `In effect from ${day(res.set.effectiveFrom)}.`,
          })
        },
        onError: (error) => {
          // Without an answer it may be saved: the history shows it then.
          void queryClient.invalidateQueries({ queryKey: getListEnvironmentalFactorSetsQueryKey() })
          toast({
            title: failedTitle(error, "Could not save", "the factor set was saved"),
            description: saveErrorMessage(error),
            variant: "destructive",
          })
        },
        onSettled: () => {
          inFlight.current = false
        },
      },
    )
  }

  const noteId = fieldId("sourceNote")
  const dateId = fieldId("effectiveFrom")
  const corrId = fieldId("correction")

  return (
    <SectionCard
      title="Add new factor set"
      description="A new set applies from its effective date. It starts from the current values, so change only what the source says. Leave a value blank if it is not known yet; it is then never treated as 0."
      actions={
        onHide ? (
          <Button type="button" variant="ghost" size="sm" className="gap-1.5" onClick={onHide}>
            <ChevronUp className="h-4 w-4" aria-hidden="true" />
            Hide form
          </Button>
        ) : undefined
      }
    >
        <form onSubmit={submit} noValidate className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor={dateId}>Effective from</Label>
              <Input
                id={dateId}
                type="date"
                value={form.effectiveFrom}
                aria-invalid={errors.effectiveFrom ? true : undefined}
                aria-describedby={errors.effectiveFrom ? `${dateId}-error` : undefined}
                onChange={(e) => setForm((f) => ({ ...f, effectiveFrom: e.target.value, correctionConfirmed: false }))}
              />
              <FieldError id={dateId} message={errors.effectiveFrom} />
            </div>
          </div>

          {past && (
            <div className="space-y-2 rounded-lg border border-warning/30 bg-warning/10 p-3">
              <p className="text-sm text-foreground">
                {day(form.effectiveFrom)} is before today ({day(today)}). Saving it changes the estimates for days that have
                already passed. The correction is written to the audit log.
              </p>
              <div className="flex items-start gap-2">
                <Checkbox
                  id={corrId}
                  checked={form.correctionConfirmed}
                  aria-invalid={errors.correction ? true : undefined}
                  aria-describedby={errors.correction ? `${corrId}-error` : undefined}
                  onCheckedChange={(v) => setForm((f) => ({ ...f, correctionConfirmed: v === true }))}
                />
                <Label htmlFor={corrId} className="text-sm leading-snug">
                  This is a correction. Apply these factors from {day(form.effectiveFrom)}.
                </Label>
              </div>
              <FieldError id={corrId} message={errors.correction} />
            </div>
          )}

          {SERVICE_CLASSES.map((cls) => {
            const f = form.classes[cls]
            const fuelId = fieldId(`${cls}.baselineFuel`)
            return (
              <fieldset key={cls} className="space-y-3 rounded-lg border p-4">
                <legend className="px-1 text-sm font-semibold">{CLASS_LABEL[cls]}</legend>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <NumberField
                    name={`${cls}.kwhPerKm`}
                    label="Energy use (kWh per km)"
                    value={f.kwhPerKm}
                    max={FACTOR_MAX.kwhPerKm}
                    error={errors[`${cls}.kwhPerKm`]}
                    onChange={(v) => setClass(cls, { kwhPerKm: v })}
                  />
                  <div className="space-y-1.5">
                    <Label htmlFor={fuelId}>Baseline fuel</Label>
                    <select
                      id={fuelId}
                      className={SELECT_CLASS}
                      value={f.baselineFuel}
                      onChange={(e) => setClass(cls, { baselineFuel: e.target.value as "" | "gasoline" | "diesel" })}
                    >
                      <option value="">Not set</option>
                      {FUELS.map((fuel) => (
                        <option key={fuel} value={fuel}>
                          {FUEL_LABEL[fuel]}
                        </option>
                      ))}
                    </select>
                    <p className="text-xs text-muted-foreground">The fuel the vehicle this class replaces would burn.</p>
                  </div>
                  <NumberField
                    name={`${cls}.baselineLitresPerKm`}
                    label="Baseline fuel use (L per km)"
                    value={f.baselineLitresPerKm}
                    max={FACTOR_MAX.baselineLitresPerKm}
                    error={errors[`${cls}.baselineLitresPerKm`]}
                    onChange={(v) => setClass(cls, { baselineLitresPerKm: v })}
                  />
                </div>
              </fieldset>
            )
          })}

          <fieldset className="space-y-3 rounded-lg border p-4">
            <legend className="px-1 text-sm font-semibold">Emission factors</legend>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <NumberField
                name="fuelEmissionKgPerLitre.gasoline"
                label="Gasoline (kg CO₂ per L)"
                help="Standard IPCC-based value for DOST to confirm."
                value={form.gasoline}
                max={FACTOR_MAX.fuelEmissionKgPerLitre}
                error={errors["fuelEmissionKgPerLitre.gasoline"]}
                onChange={(v) => setForm((s) => ({ ...s, gasoline: v }))}
              />
              <NumberField
                name="fuelEmissionKgPerLitre.diesel"
                label="Diesel (kg CO₂ per L)"
                help="Standard IPCC-based value for DOST to confirm."
                value={form.diesel}
                max={FACTOR_MAX.fuelEmissionKgPerLitre}
                error={errors["fuelEmissionKgPerLitre.diesel"]}
                onChange={(v) => setForm((s) => ({ ...s, diesel: v }))}
              />
              <NumberField
                name="gridEmissionKgPerKwh"
                label="Grid (kg CO₂ per kWh)"
                help="Published default 0.8173 (DOE 2019-2021 grid); enter the figure the project adopts."
                value={form.grid}
                max={FACTOR_MAX.gridEmissionKgPerKwh}
                error={errors.gridEmissionKgPerKwh}
                onChange={(v) => setForm((s) => ({ ...s, grid: v }))}
              />
            </div>
          </fieldset>

          <div className="space-y-1.5">
            <Label htmlFor={noteId}>Source note (required)</Label>
            <Textarea
              id={noteId}
              value={form.sourceNote}
              maxLength={SOURCE_NOTE_MAX}
              required
              aria-required="true"
              aria-invalid={errors.sourceNote ? true : undefined}
              aria-describedby={errors.sourceNote ? `${noteId}-error` : `${noteId}-help`}
              placeholder="e.g. DOST memo no. …, page …"
              onChange={(e) => setForm((f) => ({ ...f, sourceNote: e.target.value }))}
            />
            <p id={`${noteId}-help`} className="text-xs text-muted-foreground">
              Where these numbers come from. It is kept with the set and stands in the files for DOST.
            </p>
            <FieldError id={noteId} message={errors.sourceNote} />
          </div>

          <div className="flex flex-wrap items-center gap-3 border-t pt-4">
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : past ? "Save correction" : "Add factor set"}
            </Button>
            {past && (
              <p className="text-xs text-muted-foreground">Changes estimates for days that have already passed.</p>
            )}
          </div>
        </form>
    </SectionCard>
  )
}

export default function EnvironmentPage() {
  const { data, isLoading, isError, refetch, isFetching } = useListEnvironmentalFactorSets()
  const current = data ? (data.sets.find((s) => s.id === data.currentId) ?? null) : null
  // Manila "today": the server's clock when we have it, else the browser's Manila date.
  const today = data?.today ?? manilaDate(new Date())
  // The add form stays mounted (only hidden), so a half-filled form survives
  // hiding it. With no set in effect it starts open.
  const [formOpen, setFormOpen] = useState(false)
  const formRef = useRef<HTMLDivElement>(null)
  const showForm = formOpen || (data != null && current === null)

  const openForm = () => {
    setFormOpen(true)
    requestAnimationFrame(() => {
      formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
      document.getElementById(fieldId("effectiveFrom"))?.focus({ preventScroll: true })
    })
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Environmental factors"
        icon={Leaf}
        description={<>The numbers used to work out the estimated energy, fuel and CO₂. {ESTIMATED_LABEL}.</>}
        meta="Dates are Manila days"
        actions={
          data ? (
            <Button
              type="button"
              className="gap-2"
              onClick={openForm}
              aria-expanded={showForm}
              aria-controls="add-factor-set"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add factor set
            </Button>
          ) : undefined
        }
      />

      {data && isError && (
        <ErrorState
          compact
          title="The factor sets could not be read again"
          message="You see them as they were before. What you typed is still here."
          onRetry={() => refetch()}
          retrying={isFetching}
        />
      )}

      {/* The form keeps what is typed only while it is on the page. */}
      {isLoading ? (
        <LoadingState label="Loading factor sets" rows={5} />
      ) : !data ? (
        <ErrorState
          title="The factor sets could not be loaded"
          message="Nothing can be added until the current factors load, so a new set always starts from the real values."
          onRetry={() => refetch()}
          retrying={isFetching}
        />
      ) : (
        <>
          {current ? (
            <CurrentSet set={current} />
          ) : (
            <SectionCard>
              <EmptyState
                compact
                icon={Leaf}
                title="No factor set is in effect today"
                description={'Add one below. Until then every estimate shows "Not available".'}
              />
            </SectionCard>
          )}
          <History sets={data.sets} currentId={data.currentId} />
          <div id="add-factor-set" ref={formRef} hidden={!showForm} className="scroll-mt-6">
            <AddFactorSet
              today={today}
              current={current}
              onHide={current ? () => setFormOpen(false) : undefined}
            />
          </div>
        </>
      )}
    </div>
  )
}
