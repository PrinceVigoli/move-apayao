import type { OfficePhoneArea, OfficePhonesResponse } from "@workspace/api-client-react"
import { Check, Loader2, Save } from "lucide-react"
import { cardText, officePhoneRows, type OfficePhoneEdits, type OfficePhoneRow, type PhoneField } from "@/lib/office-phone"
import { SectionCard } from "@/components/section-card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { cn } from "@/lib/utils"

export const OFFICE_CARD_TITLE = "The number that drivers call"

interface CardProps {
  list: OfficePhonesResponse
  edits: OfficePhoneEdits
  now: Date
  onType: (area: OfficePhoneArea, text: string) => void
  onSave: (area: OfficePhoneArea) => void
}

const SAVE_BUTTON = {
  idle: { label: "Save", Icon: Save },
  saving: { label: "Saving…", Icon: Loader2 },
  saved: { label: "Saved", Icon: Check },
} as const

/** One number to type in. Its small line has the id `ID-note`, its error `ID-error`. */
export function phoneInput(id: string, field: PhoneField, readOnly: boolean, onType: (text: string) => void) {
  return (
    <Input
      id={id}
      type="tel"
      autoComplete="off"
      placeholder="Phone number"
      value={field.value}
      readOnly={readOnly}
      aria-invalid={field.error ? true : undefined}
      aria-describedby={field.error ? `${id}-error ${id}-note` : `${id}-note`}
      className={cn("h-11 min-w-0 flex-1 text-base tabular-nums", field.changed && "border-primary", field.error && "border-destructive")}
      onChange={(event) => onType(event.target.value)}
    />
  )
}

export function phoneError(id: string, { error }: PhoneField) {
  return (
    error && (
      <p id={`${id}-error`} role="alert" className="text-sm text-destructive-strong">
        {error}
      </p>
    )
  )
}

export const canSave = ({ changed, state }: Pick<PhoneField, "changed" | "state">) => changed && state !== "saving"

/** `what` is read out after the word on the button: "the number for Luna". */
export function saveButton(form: Pick<PhoneField, "changed" | "state">, what: string) {
  const { label, Icon } = SAVE_BUTTON[form.state]
  // Not `disabled` while saving and after it: a button that is switched off loses the keyboard focus.
  return (
    <Button
      type="submit"
      variant={form.changed ? "default" : "outline"}
      disabled={!form.changed && form.state === "idle"}
      aria-disabled={canSave(form) ? undefined : true}
      className="h-11 min-w-28 shrink-0 gap-2 aria-disabled:cursor-default"
    >
      <Icon className={cn("h-4 w-4", form.state === "saving" && "animate-spin")} aria-hidden="true" />
      {label}
      <span className="sr-only"> {what}</span>
    </Button>
  )
}

/** The numbers this admin may change, one row each. No hooks, so tests can press Save without a browser. */
export function OfficePhoneCard({ list, edits, now, onType, onSave }: CardProps) {
  const { text, below } = cardText(list)
  return (
    <SectionCard title={OFFICE_CARD_TITLE} description={text} footer={below} flush>
      <div className="divide-y">
        {officePhoneRows(list, edits, now).map((row) => phoneRow(row, onType, onSave))}
      </div>
    </SectionCard>
  )
}

function phoneRow(row: OfficePhoneRow, onType: CardProps["onType"], onSave: CardProps["onSave"]) {
  // "Santa Marcela" without its space: aria-describedby is a list of ids.
  const id = `office-phone-${row.area.replaceAll(" ", "-").toLowerCase()}`
  return (
    <form
      key={row.area}
      noValidate
      className="grid gap-x-6 gap-y-2 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] md:px-6"
      onSubmit={(event) => {
        event.preventDefault()
        if (canSave(row)) onSave(row.area)
      }}
    >
      <div className="min-w-0 space-y-1 sm:pt-1">
        <Label htmlFor={id} className="block text-sm font-semibold">
          {row.name}
          <span className="sr-only"> office phone</span>
        </Label>
        <p id={`${id}-note`} className="text-xs text-muted-foreground">
          {row.small}
        </p>
      </div>
      <div className="min-w-0 space-y-1.5">
        <div className="flex items-center gap-2">
          {phoneInput(id, row, row.state === "saving", (text) => onType(row.area, text))}
          {saveButton(row, `the number for ${row.name}`)}
        </div>
        {phoneError(id, row)}
      </div>
    </form>
  )
}
