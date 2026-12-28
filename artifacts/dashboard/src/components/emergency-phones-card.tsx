import type { EmergencyPhonesResponse, OfficePhoneArea } from "@workspace/api-client-react"
import {
  emergencyBlocks,
  ownerName,
  type EmergencyBlock,
  type EmergencyPhoneEdits,
  type EmergencyPhoneKey,
} from "@/lib/emergency-phones"
import { canSave, phoneError, phoneInput, saveButton } from "@/components/office-phone-card"
import { SectionCard } from "@/components/section-card"
import { Label } from "@/components/ui/label"

export const EMERGENCY_CARD_TITLE = "Police, rescue team and hospital"

interface CardProps {
  list: EmergencyPhonesResponse
  edits: EmergencyPhoneEdits
  now: Date
  onType: (key: EmergencyPhoneKey, text: string) => void
  onSave: (area: OfficePhoneArea) => void
}

/** The numbers the office calls for a driver in need. No hooks, so tests can press Save without a browser. */
export function EmergencyPhonesCard({ list, edits, now, onType, onSave }: CardProps) {
  const blocks = emergencyBlocks(list, edits, now)
  const others = blocks.filter((block) => !block.canEdit)
  return (
    <SectionCard
      title={EMERGENCY_CARD_TITLE}
      description="The office sees these numbers on the page of an SOS. 911 is always there."
      flush
    >
      <div className="@container divide-y">
        {blocks.filter((block) => block.canEdit).map((block) => editBlock(block, onType, onSave))}
        {others.length > 0 && (
          <p className="bg-surface-sunken px-5 py-3 text-sm text-muted-foreground md:px-6">
            You can read the numbers below, but not change them.
          </p>
        )}
        {others.map(readBlock)}
      </div>
    </SectionCard>
  )
}

/** "Santa Marcela" without its space: aria-describedby is a list of ids. */
const blockId = ({ area }: EmergencyBlock) => `emergency-phone-${area.replaceAll(" ", "-").toLowerCase()}`
const heading = (block: EmergencyBlock) => (
  <h3 id={blockId(block)} className="text-sm font-semibold">
    {block.name}
  </h3>
)
/** Three in a row as soon as the card has room for three whole numbers; beside the menu a tablet has not. */
const GRID = "grid gap-x-4 gap-y-3 @xl:grid-cols-3"

function editBlock(block: EmergencyBlock, onType: CardProps["onType"], onSave: CardProps["onSave"]) {
  const owner = ownerName(block.area)
  return (
    <form
      key={block.area}
      noValidate
      aria-labelledby={blockId(block)}
      className="space-y-3 px-5 py-4 md:px-6"
      onSubmit={(event) => {
        event.preventDefault()
        if (canSave(block)) onSave(block.area)
      }}
    >
      {heading(block)}
      <div className={GRID}>
        {block.fields.map((field) => {
          const id = `${blockId(block)}-${field.kind}`
          return (
            <div key={field.kind} className="min-w-0 space-y-1.5">
              <Label htmlFor={id} className="block text-sm">
                {field.label}
                <span className="sr-only"> of {owner}</span>
              </Label>
              {phoneInput(id, field, block.state === "saving", (text) => onType(field.key, text))}
              <p id={`${id}-note`} className="text-xs text-muted-foreground">
                {field.small}
              </p>
              {phoneError(id, field)}
            </div>
          )
        })}
      </div>
      <div className="flex justify-end">{saveButton(block, `the numbers of ${owner}`)}</div>
    </form>
  )
}

function readBlock(block: EmergencyBlock) {
  return (
    <div key={block.area} className="space-y-3 px-5 py-4 md:px-6">
      {heading(block)}
      <dl className={GRID}>
        {block.fields.map((field) => (
          <div key={field.kind} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{field.label}</dt>
            <dd className={field.value ? "text-base tabular-nums" : "text-sm text-muted-foreground"}>{field.value || field.small}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
