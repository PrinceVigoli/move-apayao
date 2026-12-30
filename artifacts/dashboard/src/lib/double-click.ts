import type { MouseEvent, PointerEvent, SyntheticEvent } from "react"

/** The second half of a double click: this soon after the change (ms) and this close to the first (px, a finger is not exact). */
const SOON = 600
const CLOSE = 40

/** Where the last press was, anywhere: a window that opens was not there yet to notice the press that opened it. */
let pressed = { x: 0, y: 0 }
globalThis.window?.addEventListener("pointerdown", ({ clientX: x, clientY: y }) => void (pressed = { x, y }), true)

const stop = (event: SyntheticEvent) => {
  event.preventDefault()
  event.stopPropagation()
}

/** A window that has been answered fades out for a moment, and its buttons are on again: a press then would answer it twice. */
export function stopWhileClosing(event: MouseEvent<HTMLElement>) {
  if (event.currentTarget.dataset.state === "closed") stop(event)
}

/**
 * For a page that puts something else under the pointer when a button is
 * pressed. The second half of a double click would then press what it never
 * saw: move a pin, switch something off. Call `switched` in a layout effect,
 * because a slow computer takes the next press before other effects run.
 */
export function doubleClickGuard() {
  let switchedAt = -Infinity
  let last = pressed
  let downAt = 0
  let second = false
  return {
    switched() {
      switchedAt = performance.now()
    },
    onPointerDownCapture(event: PointerEvent) {
      const { clientX: x, clientY: y } = event
      downAt = event.timeStamp
      second = downAt - switchedAt <= SOON && Math.hypot(x - last.x, y - last.y) <= CLOSE
      last = { x, y }
      if (second) stop(event)
    },
    onClickCapture(event: MouseEvent) {
      if (event.detail === 0) return // Enter or Space, they press what has the focus
      // A finger can be down while the screen changes. The click then goes to what is under it when it goes up.
      const cameUpUnderIt = downAt < switchedAt && event.timeStamp - switchedAt <= SOON
      if (second || cameUpUnderIt) stop(event)
    },
  }
}
