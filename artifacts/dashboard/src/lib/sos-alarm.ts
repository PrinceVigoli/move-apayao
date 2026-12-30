/**
 * What the line on top of every page says about the SOS sound. A browser plays
 * nothing before somebody has clicked, and a person may have switched the sound
 * off. The office must see both on a quiet day, not when a driver needs help.
 */
export type AlarmLine = { tone: "good" | "warning"; text: string; button: "Test" | "Turn the sound on" }

/** The button was pressed and there is still no sound. */
export const SOUND_REFUSED = "The browser did not allow the sound. Click the button once more."

/** What was said after a press on the button stands this long. */
export const TESTED_SHOWN_MS = 15_000

/** After a test. A computer without loudspeakers plays the alarm too, so only the person can say whether it is heard. */
export function soundTested(phone: boolean): string {
  return phone
    ? "You should hear it now. No sound? Check the volume and the silent mode."
    : "You should hear the alarm now. No sound? Turn up the volume of this computer."
}

/** The same in the line on top of the page. That line soon goes away, so it also says where the next test is. */
export function soundTestedAbove(phone: boolean): string {
  return phone
    ? soundTested(phone)
    : "You should hear the alarm now. No sound? Turn up the volume, then test it again on the page SOS."
}

const COMPUTER = {
  off: "The SOS sound is switched off on this computer.",
  silent: "This computer can't ring for an SOS yet.",
  discarded: "The browser had closed this page to save memory. It did not ring in that time.",
  rings: "The sound is on.",
}

/** A phone stops a page as soon as another app or the lock screen is in front of it. */
const PHONE: typeof COMPUTER = {
  off: "The SOS sound is switched off on this phone.",
  silent: "This phone can't ring for an SOS yet.",
  discarded: "The phone had closed this page. It did not ring in that time.",
  rings: "This phone rings only while this page is open on the screen.",
}

/** Null while there is nothing true to say: before the first answer, and while the page can't ask for SOS at all. */
export function alarmLine(input: {
  loaded: boolean
  feedOk: boolean
  muted: boolean
  running: boolean
  phone: boolean
  /** The browser had thrown the page away and has now loaded it again. */
  discarded: boolean
}): AlarmLine | null {
  if (!input.loaded || !input.feedOk) return null
  const words = input.phone ? PHONE : COMPUTER
  if (input.muted) return { tone: "warning", text: words.off, button: "Turn the sound on" }
  if (!input.running) {
    return { tone: "warning", text: input.discarded ? words.discarded : words.silent, button: "Turn the sound on" }
  }
  return { tone: "good", text: words.rings, button: "Test" }
}

/** Everything the line can say on this device. */
export function alarmTexts(phone: boolean): string[] {
  return [...Object.values(phone ? PHONE : COMPUTER), SOUND_REFUSED, soundTestedAbove(phone)]
}
