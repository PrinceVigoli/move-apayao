import { useEffect, useRef, useState, type RefObject } from "react"

/** So long nobody has pressed anything: a second click may follow the first. */
const PAUSE_MS = 2_000
/** No press counts for longer. The page does not hear the end of every one, for example when the browser opens a menu. */
const HELD_MS = 10_000
/** A press begins with the first of these. A finger that starts to scroll ends it with "pointercancel". */
const PRESS = ["pointerdown", "pointerup", "pointercancel", "click", "keydown"] as const

/**
 * The line that stands above the page now, and whether it only waits to go; null when there is none. When a line comes
 * or goes, everything below it moves, and a click that is just going on hits something else. So `wanted` comes while no
 * button is down, or takes the place of the line that is there. A line goes with the next page, where everything is new
 * anyway, or when nobody has pressed anything for a moment and the keyboard is not in `box`. `now` has to tick.
 */
export function useLineBetweenPresses(
  wanted: string | null,
  page: string,
  now: number,
  box: RefObject<HTMLElement | null>,
): { line: string; leaving: boolean } | null {
  const press = useRef({ at: -Infinity, down: false })
  useEffect(() => {
    const onPress = ({ type }: Event) => {
      press.current = { at: Date.now(), down: type === "pointerdown" || (type === "keydown" && press.current.down) }
    }
    for (const type of PRESS) document.addEventListener(type, onPress, { capture: true })
    return () => {
      for (const type of PRESS) document.removeEventListener(type, onPress, { capture: true })
    }
  }, [])

  // The press that led here is over, and nobody aims at anything on a new page yet.
  useEffect(() => void (press.current.at = -Infinity), [page])

  /** The line that was there last, and on which page. */
  const [last, setLast] = useState(wanted === null ? null : { line: wanted, page })
  useEffect(() => {
    const since = Math.abs(now - press.current.at)
    const down = press.current.down && since < HELD_MS
    if (wanted !== null) {
      if (last ? last.line !== wanted || last.page !== page : !down) setLast({ line: wanted, page })
    } else if (last) {
      const calm = !down && since >= PAUSE_MS && !box.current?.querySelector(":focus-visible")
      if (last.page !== page || calm) setLast(null)
    }
  }, [wanted, page, now, last, box])

  if (!last) return null
  if (wanted !== null) return { line: wanted, leaving: false }
  return last.page === page ? { line: last.line, leaving: true } : null
}
