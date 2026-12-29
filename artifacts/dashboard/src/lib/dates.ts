/**
 * How the office reads a day and a time, everywhere the same: "28 Dec 2026, 6:05 PM".
 * Always Manila time, whatever the computer is set to. Nothing, or something
 * that is no date, gives an empty text.
 */
type Moment = string | number | Date | null | undefined

const PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Manila",
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
})

// Put together from its parts: browsers differ in the order, in "pm" and in
// the blank before it, and a narrow one can't be searched or copied well.
function read(value: Moment) {
  if (value === null || value === undefined || value === "") return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const part = Object.fromEntries(PARTS.formatToParts(date).map(({ type, value: text }) => [type, text]))
  return { day: `${part.day} ${part.month} ${part.year}`, clock: `${part.hour}:${part.minute} ${part.dayPeriod!.toUpperCase()}` }
}

/** "28 Dec 2026" */
export function day(value: Moment): string {
  return read(value)?.day ?? ""
}

/** "6:05 PM" */
export function clock(value: Moment): string {
  return read(value)?.clock ?? ""
}

/** "28 Dec 2026, 6:05 PM" */
export function dateTime(value: Moment): string {
  const at = read(value)
  return at ? `${at.day}, ${at.clock}` : ""
}

/** "6:05 PM", with the day in front when it was not today. */
export function timeWords(value: Moment, now: Date): string {
  return day(value) === day(now) ? clock(value) : dateTime(value)
}

const DAY_MS = 86_400_000

/** "Today, 6:05 PM", "Yesterday, 6:05 PM", else the full form. */
export function when(value: Moment, now: Date = new Date()): string {
  const at = read(value)
  if (!at) return ""
  if (at.day === day(now)) return `Today, ${at.clock}`
  // Manila has no summer time, so 24 hours earlier is always the day before.
  if (at.day === day(now.getTime() - DAY_MS)) return `Yesterday, ${at.clock}`
  return `${at.day}, ${at.clock}`
}
