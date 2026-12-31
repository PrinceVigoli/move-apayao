/** True when it rings, false when the browser does not allow it, null when a later press or a real SOS has taken over. */
type Ring = () => Promise<boolean | null>

let bar: Ring | null = null

/**
 * The bar on top of every page has the alarm. The card on the SOS page asks it to ring: a test must use the sound that
 * a real SOS uses, and give it back to an SOS that somebody had made silent.
 */
export function offerAlarm(ring: Ring): () => void {
  bar = ring
  return () => {
    if (bar === ring) bar = null
  }
}

export const testAlarm: Ring = async () => (bar ? bar() : false)

/** The button was pressed and there is still no sound. */
export const SOUND_REFUSED = "The browser did not allow the sound. Click the button once more."

/** The answer to a press stands this long. */
export const TESTED_SHOWN_MS = 15_000

/** After a test. A computer without loudspeakers plays the alarm too, so only the person can say whether it is heard. */
export function soundTested(phone: boolean): string {
  return phone
    ? "You should hear it now. No sound? Check the volume and the silent mode."
    : "You should hear the alarm now. No sound? Turn up the volume of this computer."
}
