import type { AuditLog } from "./audit-words"

/** So many lines come with each press of "Show older lines". */
const STEP = 50
/** So many lines that are already shown are asked for again: lines of one moment can change places. */
const OVERLAP = 10
/** One more than a step needs tells whether there are older lines. */
const LIMIT = OVERLAP + STEP + 1

export interface AuditPage {
  lines: AuditLog[]
  /** There are no older lines than these. */
  end: boolean
}

/**
 * The next older lines after the ones that are shown (`have`, newest first).
 * The server counts from the newest line, so every new line moves the older
 * ones one place down: the answer can start with lines that are known, or that
 * are new and belong on top. It is read on until enough older ones are found.
 */
export async function olderLines(
  ask: (limit: number, offset: number) => Promise<AuditLog[]>,
  have: readonly AuditLog[],
): Promise<AuditPage> {
  const known = new Set(have.map(({ id }) => id))
  const oldest = have.at(-1)?.createdAt
  const found: AuditLog[] = []
  let offset = Math.max(0, have.length - OVERLAP)
  for (;;) {
    const answer = await ask(LIMIT, offset)
    for (const line of answer) {
      if (known.has(line.id) || (oldest && line.createdAt > oldest)) continue
      known.add(line.id)
      found.push(line)
    }
    if (found.length > STEP || answer.length < LIMIT) return { lines: found.slice(0, STEP), end: found.length <= STEP }
    offset += STEP
  }
}

/** Under the list. `fitting` is how many lines search and filter leave over, when one of them is used. */
export function auditCountText({ lines, end, fitting }: { lines: number; end: boolean; fitting?: number }): string {
  const which = lines === 1 ? "1 line" : `${end ? "all" : "the newest"} ${lines} lines`
  const text =
    fitting === undefined
      ? `Showing ${which}.`
      : `Search and filter look at ${which}: ${fitting === 0 ? "none fits" : fitting === 1 ? "1 fits" : `${fitting} fit`}.`
  return end ? `${text} There are no older ones.` : text
}
