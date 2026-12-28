import type { MouseEvent, PointerEvent, SyntheticEvent } from "react"

/** The second half of a double click: this soon after the change (ms) and this close to the first (px, a finger is not exact). */
const SOON = 600
const CLOSE = 40

/**
 * For a page that puts something else under the pointer when a button is
 * pressed. The second half of a double click would then press what it never
 * saw: move a pin, switch something off. Call `switched` in a layout effect,
 * because a slow computer takes the next press before other effects run.
 */
export function doubleClickGuard() {
  let switchedAt = -Infinity
  let last = { x: 0, y: 0 }
  let second = false
  const stop = (event: SyntheticEvent) => {
    event.preventDefault()
    event.stopPropagation()
  }
  return {
    switched() {
      switchedAt = performance.now()
    },
    onPointerDownCapture(event: PointerEvent) {
      const { clientX: x, clientY: y } = event
      second = event.timeStamp - switchedAt <= SOON && Math.hypot(x - last.x, y - last.y) <= CLOSE
      last = { x, y }
      if (second) stop(event)
    },
    onClickCapture(event: MouseEvent) {
      if (second && event.detail > 0) stop(event) // 0: Enter or Space, they press what has the focus
    },
  }
}
