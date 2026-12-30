import { useState, type ReactNode } from "react"
import { cn } from "@/lib/utils"
import { Select, SelectContent, SelectTrigger, SelectValue } from "./ui/select"

export interface StatusSelectProps {
  id: string
  /** For a screen reader: "Change status of flood #12". */
  label: string
  value: string
  saving: boolean
  onChoose: (value: string) => void
  className?: string
  /** The choices, as `<SelectItem>`. */
  children: ReactNode
}

/**
 * A status that is saved as soon as it is chosen. While one is being saved no
 * other can be chosen. It is not `disabled` then: a control that is switched
 * off loses the keyboard focus, and the keyboard starts at the top again.
 */
export function StatusSelect({ id, label, value, saving, onChoose, className, children }: StatusSelectProps) {
  const [open, setOpen] = useState(false)
  return (
    <Select
      value={value}
      // A letter chooses too, without opening it.
      onValueChange={(next) => saving || onChoose(next)}
      open={open}
      onOpenChange={(next) => setOpen(next && !saving)}
    >
      <SelectTrigger
        id={id}
        aria-label={label}
        aria-disabled={saving || undefined}
        className={cn("aria-disabled:cursor-not-allowed aria-disabled:opacity-50", className)}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>{children}</SelectContent>
    </Select>
  )
}
