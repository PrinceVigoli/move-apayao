import { PlusCircle } from "lucide-react"
import { Button, type ButtonProps } from "@/components/ui/button"
import { READING_AGAIN } from "@/lib/request-error"

/**
 * The button for a new one. It waits (`waits`) while the answer to the last one
 * is lost and the list can't show yet whether that one was saved. Not
 * `disabled`: the window that closes gives it the keyboard focus back, and a
 * button that is switched off can't take it.
 */
export function NewButton({ waits, onClick, children, ...props }: Omit<ButtonProps, "className"> & { waits: boolean }) {
  return (
    <Button
      {...props}
      aria-disabled={waits || undefined}
      className="gap-2 aria-disabled:cursor-default aria-disabled:opacity-50"
      onClick={(event) => {
        if (!waits) onClick?.(event)
      }}
    >
      <PlusCircle className="h-4 w-4" aria-hidden="true" />
      {waits ? READING_AGAIN : children}
    </Button>
  )
}
