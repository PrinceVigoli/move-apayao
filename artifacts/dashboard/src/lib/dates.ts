/**
 * How the office reads a day and a time, everywhere the same: "28 Dec 2026, 6:05 PM".
 * The list of what waits says it in whole sentences: "since 22 December".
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

const LONG = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Manila",
  weekday: "long",
  year: "numeric",
  month: "long",
  day: "numeric",
})

function dateOf(value: Moment): Date | null {
  if (value === null || value === undefined || value === "") return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

// Put together from its parts: browsers differ in the order, in "pm" and in
// the blank before it, and a narrow one can't be searched or copied well.
function partsOf(format: Intl.DateTimeFormat, date: Date) {
  return Object.fromEntries(format.formatToParts(date).map(({ type, value: text }) => [type, text]))
}

function read(value: Moment) {
  const date = dateOf(value)
  if (!date) return null
  const part = partsOf(PARTS, date)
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

function isToday(value: Moment, now: Date): boolean {
  return day(value) === day(now)
}

// Manila has no summer time, so 24 hours earlier is always the day before.
function isYesterday(value: Moment, now: Date): boolean {
  return day(value) === day(now.getTime() - DAY_MS)
}

/** "Today, 6:05 PM", "Yesterday, 6:05 PM", else the full form. */
export function when(value: Moment, now: Date = new Date()): string {
  const at = read(value)
  if (!at) return ""
  if (isToday(value, now)) return `Today, ${at.clock}`
  if (isYesterday(value, now)) return `Yesterday, ${at.clock}`
  return `${at.day}, ${at.clock}`
}

/** "Monday, 28 December 2026" */
export function longDay(value: Moment): string {
  const date = dateOf(value)
  if (!date) return ""
  const part = partsOf(LONG, date)
  return `${part.weekday}, ${part.day} ${part.month} ${part.year}`
}

const HALF_A_YEAR_MS = 183 * DAY_MS

/** "22 December"; the year only when the day is more than half a year away. */
export function dayWords(value: Moment, now: Date): string {
  const date = dateOf(value)
  if (!date) return ""
  const part = partsOf(LONG, date)
  const words = `${part.day} ${part.month}`
  return Math.abs(date.getTime() - now.getTime()) > HALF_A_YEAR_MS ? `${words} ${part.year}` : words
}

/** After "from": "today, 9:07 AM", "yesterday, 9:07 AM", "22 December". */
export function fromWords(value: Moment, now: Date): string {
  if (isToday(value, now)) return `today, ${clock(value)}`
  return isYesterday(value, now) ? `yesterday, ${clock(value)}` : dayWords(value, now)
}

/** After a verb: "at 7:00 AM", "yesterday at 7:00 AM", "on 22 December at 7:00 AM". */
export function atWords(value: Moment, now: Date): string {
  const at = clock(value)
  if (!at || isToday(value, now)) return at && `at ${at}`
  return isYesterday(value, now) ? `yesterday at ${at}` : `on ${dayWords(value, now)} at ${at}`
}

/** After "since": "10:45 AM", "yesterday, 10:45 AM", "22 December". */
export function sinceWords(value: Moment, now: Date): string {
  return isToday(value, now) ? clock(value) : fromWords(value, now)
}

/** After "since", for what waits for days: "10:45 AM" today, else only the day: "27 December". */
export function sinceDay(value: Moment, now: Date): string {
  return isToday(value, now) ? clock(value) : dayWords(value, now)
}
