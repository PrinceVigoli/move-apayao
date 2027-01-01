import type { SosClosingResult } from "@workspace/api-client-react"

export interface SosDraft {
  result: SosClosingResult | null
  note: string
}
export const NOTHING_TYPED: SosDraft = { result: null, note: "" }

/** Longer than from a Friday evening to the Tuesday after a holiday. Then the words are forgotten, and the SOS too. */
const FORGOTTEN_MS = 4 * 24 * 60 * 60_000

/**
 * What each admin typed to close an SOS, until it is closed: "<id of the admin> <id of the SOS>". The window itself
 * sends people away when another driver needs help. Only in the memory of this page: the words are about somebody in
 * need, and the next account on this computer must not find them. `at`: when they last changed something.
 */
export const typedToClose = new Map<string, { draft: SosDraft; at: number }>()

/** Somebody wrote how this SOS ended, and their words are not saved yet. A choice alone is one press and no loss. */
export const hasTypedToClose = (id: number): boolean =>
  [...typedToClose].some(
    ([key, { draft, at }]) =>
      key.endsWith(` ${id}`) && draft.note.trim() !== "" && Math.abs(Date.now() - at) < FORGOTTEN_MS,
  )
