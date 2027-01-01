import type { SosClosingResult } from "@workspace/api-client-react"

export interface SosDraft {
  result: SosClosingResult | null
  note: string
}
export const NOTHING_TYPED: SosDraft = { result: null, note: "" }

/**
 * What each admin typed to close an SOS, until it is closed: "<id of the admin> <id of the SOS>". The window itself
 * sends people away when another driver needs help. Only in the memory of this page: the words are about somebody in
 * need, and the next account on this computer must not find them.
 */
export const typedToClose = new Map<string, SosDraft>()

/** Somebody began to close this SOS, and their words are not saved yet. */
export const hasTypedToClose = (id: number): boolean =>
  [...typedToClose].some(([key, { result, note }]) => key.endsWith(` ${id}`) && (result !== null || note.trim() !== ""))
