import { useLayoutEffect, useState } from "react"
import { doubleClickGuard } from "@/lib/double-click"

/**
 * For a box where something else comes under the pointer when `what` changes,
 * and for a window that comes up there itself: goes on the box as props. What
 * is pressed at the same place right after it is the second half of a double click.
 */
export function useDoubleClickGuard(what?: string) {
  const [guard] = useState(doubleClickGuard)
  useLayoutEffect(() => guard.switched(), [guard, what])
  return { onPointerDownCapture: guard.onPointerDownCapture, onClickCapture: guard.onClickCapture }
}
