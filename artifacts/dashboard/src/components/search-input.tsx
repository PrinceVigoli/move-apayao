import * as React from "react"
import { Search, X } from "lucide-react"
import { cn } from "@/lib/utils"
import { Input } from "./ui/input"

export interface SearchInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> {
  value: string
  onValueChange: (value: string) => void
  /**
   * Accessible name, required: a placeholder is not a label. Shown to screen
   * readers only, e.g. "Search drivers".
   */
  label: string
  className?: string
  inputClassName?: string
}

/**
 * A labelled search box with a search icon and a clear button. Filtering is
 * the page's job; this only reports the text.
 */
export const SearchInput = React.forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  { value, onValueChange, label, placeholder, className, inputClassName, ...props },
  ref,
) {
  const innerRef = React.useRef<HTMLInputElement | null>(null)
  const setRefs = (node: HTMLInputElement | null) => {
    innerRef.current = node
    if (typeof ref === "function") ref(node)
    else if (ref) ref.current = node
  }

  return (
    <div className={cn("relative w-full sm:w-72", className)}>
      <Search
        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
      <Input
        ref={setRefs}
        type="search"
        aria-label={label}
        placeholder={placeholder ?? `${label}…`}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value) {
            event.preventDefault()
            onValueChange("")
          }
        }}
        className={cn("pl-9 pr-9 [&::-webkit-search-cancel-button]:hidden", inputClassName)}
        {...props}
      />
      {value && (
        <button
          type="button"
          onClick={() => {
            onValueChange("")
            innerRef.current?.focus()
          }}
          aria-label="Clear search"
          className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 sm:right-1.5 sm:h-7 sm:w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  )
})
