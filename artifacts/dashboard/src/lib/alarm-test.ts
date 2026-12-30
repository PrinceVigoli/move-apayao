/** True when it rings, false when the browser does not allow it, null when a later press or a real SOS has taken over. */
type Ring = () => Promise<boolean | null>

let bar: Ring | null = null

/**
 * The bar on top of every page has the alarm. The card on the SOS page asks it to ring: a test must use the sound that
 * a real SOS uses, and switch it on when somebody had switched it off.
 */
export function offerAlarm(ring: Ring): () => void {
  bar = ring
  return () => {
    if (bar === ring) bar = null
  }
}

export const testAlarm: Ring = async () => (bar ? bar() : false)
