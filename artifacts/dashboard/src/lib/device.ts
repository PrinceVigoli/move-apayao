/** Whether this holds for the device; no when the browser can't say. */
export function deviceHas(query: string): boolean {
  try {
    return window.matchMedia(query).matches
  } catch {
    return false
  }
}

/** A finger as the main pointer: a phone or a tablet. */
export const isTouchDevice = () => deviceHas("(pointer: coarse)")
