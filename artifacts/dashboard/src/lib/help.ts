/**
 * The words of the page Help: what to do when an SOS comes, and what each page
 * is for. Pure, so it is tested without React. Which pages an account has,
 * their names and their order come from the menu (nav.ts), never from here.
 */
import { menuFor, type NavItemDef } from "./nav"
import { listed } from "./what-waits"

export interface HelpPage {
  href: string
  /** Its word in the menu. */
  word: string
  /** What it is for. help.test.ts finds a page without one. */
  sentence: string | undefined
  /** The word that stood in the menu until December 2026, when that was another one. */
  before: string | null
}

export interface HelpGroup {
  /** null: a menu without headings. */
  heading: string | null
  pages: HelpPage[]
}

/**
 * The five steps. Every word in quotation marks stands on a button or in the
 * menu, exactly like this: who changes one there changes it here too
 * (pages/help.test.ts compares them).
 */
export function sosSteps(mayClose: boolean): string[] {
  return [
    'Press "Open" in the red line on top of the page, or "SOS" in the menu.',
    'Press "I take it", and once more in the window that opens. Then everybody sees that you take care of it.',
    "Call the driver. The page shows what is known: the phone number, the last place that the phone sent, and the ride.",
    "No answer, or help is needed? Call the police, the rescue team, the hospital or 911. The numbers stand on the same page. Where one is missing, call\u00a0911.",
    mayClose
      ? 'When the driver is safe or help has come, press "Close the SOS" and choose how it ended.'
      : "When the driver is safe or help has come, tell the provincial office. Only that office can close the SOS.",
  ]
}

const SENTENCES: Readonly<Record<string, string>> = {
  "/": "Everything that waits for the office, the most urgent on top.",
  "/sos": "Every SOS that is not closed yet. Take it here and call the driver.",
  "/fleet": "Where every driver is now, and who is free, on a ride or offline.",
  "/trips": "The rides that passengers order, and why some were cancelled.",
  "/incidents": "Accidents, floods, vehicle problems, safety reports and messages from a chat, sent by drivers and passengers.",
  "/drivers": "The drivers, new drivers who wait for your yes, and everybody else who has an account.",
  "/loops": "The trips of the e-jeep for each day, and its stops.",
  "/etrike-routes": "The routes of the e-trikes with their stops, drivers and waiting passengers.",
  "/terminals": "Where c-trike drivers wait in line.",
  "/places": "The places that passengers can search for when they book a c-trike.",
  "/fare-policy": "What a ride with a c-trike costs.",
  "/office-phone": "The number that drivers call, and the numbers of the police, the rescue team and the hospital.",
  "/analytics": "How many rides there were, the fares and the kilometres, day by day.",
  "/reports": "Excel and PDF files with the numbers of a period.",
  "/trackers": "The GPS trackers in the e-trikes, and which one is silent or has no power.",
  "/account-deletion": "People who want their account deleted. Each one must be done within 30 days.",
  "/feedback": "What people write about the app.",
  "/charging-stations": "Where e-jeeps and trikes can charge.",
  "/subscriptions": "The plans of passengers and drivers, and when each one ends.",
  "/environment": "The numbers behind the estimates of energy, fuel and CO₂.",
  "/wellness": "The heart rate of e-jeep drivers who agreed to it, from their watches.",
  "/audit-logs": "Who did what in this admin system, and when.",
  "/gis-intelligence": "Roads that drivers often take, found from the positions of their phones.",
}

/** Where the server shows a town only what is its own. */
const TOWN_SENTENCES: Readonly<Record<string, string>> = {
  "/": "Everything that waits for you in your town, the most urgent on top.",
  "/sos": "Every SOS from a driver of your town that is not closed yet. Take it here and call the driver.",
  "/fleet": "Where the drivers of your town are now, and who is free, on a ride or offline.",
  "/incidents": "Past and current SOS from drivers of your town.",
  "/drivers": "The drivers of your town, and new drivers who wait for your yes.",
  "/reports": "Excel and PDF files about the drivers of your town.",
}

/** The words of the old menu, for the pages that have another one now. */
const OLD_WORDS: Readonly<Record<string, string>> = {
  "/sos": "SOS alerts",
  "/fleet": "Fleet map",
  "/trips": "Trips",
  "/incidents": "Incidents",
  "/drivers": "Drivers",
  "/users": "Users",
  "/fare-policy": "C-trike fare policy",
  "/office-phone": "Phone numbers",
  "/analytics": "Analytics",
  "/reports": "Reports",
}

/** Every page in the menu of one account, except Help itself. `allowed` as in `menuFor`. */
export function helpGroups(role: string | null | undefined, allowed: Iterable<string>): HelpGroup[] {
  const sentences = role === "municipal_admin" ? { ...SENTENCES, ...TOWN_SENTENCES } : SENTENCES
  const explained = ({ href, label, also = [] }: NavItemDef): HelpPage => {
    const before = listed([href, ...also].flatMap((page) => OLD_WORDS[page] ?? []))
    // For a town "Drivers" is still "Drivers".
    return { href, word: label, sentence: sentences[href], before: before && before !== label ? before : null }
  }
  const { groups, more } = menuFor(role, allowed)
  return [...groups, { label: "More", items: more }]
    .filter(({ items }) => items.length > 0)
    .map(({ label, items }) => ({ heading: label, pages: items.map(explained) }))
}
