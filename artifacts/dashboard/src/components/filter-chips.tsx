import { cn } from "@/lib/utils"
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group"

export interface FilterChipOption<T extends string> {
  value: T
  label: string
  /** Optional count shown after the label. */
  count?: number
}

export interface FilterChipsProps<T extends string> {
  /** Accessible name of the group, e.g. "Driver status". */
  label: string
  value: T
  onValueChange: (value: T) => void
  options: ReadonlyArray<FilterChipOption<T>>
  className?: string
  size?: "sm" | "default"
}

/**
 * A single-choice segmented filter (Radix ToggleGroup: arrow keys move, the
 * pressed state is announced). One option is always selected; clicking the
 * selected option again keeps it.
 */
export function FilterChips<T extends string>({
  label,
  value,
  onValueChange,
  options,
  className,
  size = "default",
}: FilterChipsProps<T>) {
  return (
    <ToggleGroup
      type="single"
      aria-label={label}
      value={value}
      onValueChange={(next) => {
        if (next) onValueChange(next as T)
      }}
      className={cn("inline-flex flex-wrap justify-start gap-1 rounded-lg border bg-surface-sunken p-1", className)}
    >
      {options.map((option) => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          className={cn(
            "rounded-md px-2 text-muted-foreground sm:px-3 hover:bg-card hover:text-foreground",
            "data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-sm",
            size === "sm" ? "h-11 text-xs sm:h-7" : "h-11 sm:h-8",
          )}
        >
          {option.label}
          {option.count !== undefined && (
            <span className="rounded-full bg-muted px-1.5 text-[11px] font-semibold tabular-nums text-muted-foreground">
              {option.count}
            </span>
          )}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
