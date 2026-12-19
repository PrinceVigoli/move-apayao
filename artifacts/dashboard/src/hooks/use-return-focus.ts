import { useCallback, useRef } from "react"

/**
 * Focus return for a Radix Dialog opened from a button outside its
 * DialogTrigger (a PageHeader action, an empty-state button). Radix only
 * returns focus to its own trigger, so without this, closing the dialog drops
 * keyboard and screen-reader focus on <body>.
 *
 * Call `remember(event.currentTarget)` in the opening button's click handler
 * (Safari does not focus a clicked button, so document.activeElement is not
 * enough), and pass `onCloseAutoFocus` to DialogContent.
 */
export function useReturnFocus() {
  const openerRef = useRef<HTMLElement | null>(null)

  const remember = useCallback((opener?: HTMLElement | null) => {
    const active = opener ?? (typeof document === "undefined" ? null : document.activeElement)
    openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null
  }, [])

  const onCloseAutoFocus = useCallback((event: Event) => {
    const opener = openerRef.current
    openerRef.current = null
    if (opener && opener.isConnected) {
      event.preventDefault()
      opener.focus()
    }
  }, [])

  return { remember, onCloseAutoFocus }
}
