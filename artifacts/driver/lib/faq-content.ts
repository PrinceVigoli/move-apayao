/**
 * "Common questions" for the drivers, in plain words. The text is part of the
 * app, so it opens with no signal. Name buttons exactly as the screens do.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
import type { AppVariant } from "./app-variant";

export interface FaqItem {
  id: string;
  q: string;
  a: string;
}

const SOS: FaqItem = {
  id: "sos",
  q: "How do I use SOS?",
  a: "Hold the SOS button for 3 seconds. The MOVE office is alerted, and gets your location if Location is on. You can also call 911.",
};

const CTRIKE: readonly FaqItem[] = [
  {
    id: "requests",
    q: "How do I get ride requests?",
    a: 'Tap "Go online" and keep the app open. A request rings and fills the screen. You have 30 seconds to accept.',
  },
  {
    id: "fare",
    q: "How is the fare worked out?",
    a: "It covers your way to the pickup plus the trip. You see both distances and the fare before you accept. It does not change after that.",
  },
  {
    id: "new-fare",
    q: 'Why does it say "Waiting for the passenger to OK the new fare"?',
    a: "The fare is more than ₱10 above what the passenger was shown. They have 30 seconds. No answer means the ride goes on.",
  },
  {
    id: "start-trip",
    q: "How do I start a trip?",
    a: 'When your passenger is on board, tap "Passenger on board · Start trip". No code is needed.',
  },
  {
    id: "no-show",
    q: "The passenger is not there.",
    a: 'Tap "I\'ve arrived at pickup" and wait 5 minutes. Then tap "Passenger not here? Cancel – no-show".',
  },
  { id: "paid", q: "How am I paid?", a: "The passenger pays you in cash. The app shows how much to collect." },
  {
    id: "route",
    q: "The route is not loading.",
    a: 'Follow the distance and direction on the screen and tap "Try again".',
  },
  {
    id: "walk-up",
    q: "What is a walk-up?",
    a: 'A passenger who gets on without booking. Tap "＋ Walk-up" to start. At the end, tap "Finish walk-up" and enter the cash you collected.',
  },
  SOS,
];

const LGU: readonly FaqItem[] = [
  { id: "start-duty", q: "How do I start work?", a: 'Tap "Start duty". Passengers can then see you on the map.' },
  { id: "end-duty", q: "How do I stop?", a: 'Open Details and tap "End duty".' },
  {
    id: "no-signal",
    q: "There is no signal. What now?",
    a: 'Keep driving. Your route and stops stay on the screen. On an e-jeep, hop on, got off, "Not here" and "Arrived" are saved and sent later. You do not need to repeat them. "Open boarding", "Start trip", "End this trip" and "Full" need signal: tap again when the signal is back.',
  },
  {
    id: "no-route",
    q: "It says I have no route or e-jeep.",
    a: 'Ask the MOVE office to assign you, then tap "Check again".',
  },
  SOS,
];

const EJEEP: readonly FaqItem[] = [
  {
    id: "hop-on",
    q: "Someone hops on between stops.",
    a: 'Tap "＋ 1 hopped on", one tap for each person.',
  },
  {
    id: "undo",
    q: "I tapped by mistake.",
    a: 'Tap "Undo" right away. Later, correct the count with "＋ 1 hopped on" or "− 1 got off".',
  },
  {
    id: "not-here",
    q: "A booked passenger is not there.",
    a: 'Tap "Not here", and the place is free again. Tap "Later" if they may still come.',
  },
  {
    id: "arrived",
    q: 'When do I tap "Arrived"?',
    a: 'When you reach the stop. The trip then moves to the next stop, and ends at the last one. Tap "− 1 got off" for each person who leaves, so their place is free again.',
  },
];

const ETRIKE: readonly FaqItem[] = [
  { id: "waiting", q: 'What does "3 waiting" mean?', a: 'Three people tapped "I\'m waiting here" at that stop.' },
  {
    id: "full",
    q: 'When do I use "Full"?',
    a: "When you have no space. Turn it off when there is space again.",
  },
];

/** The questions for this app. `mode` is the LGU driver's vehicle; null (not known yet) gives both lists. */
export function driverFaq(variant: AppVariant, mode: "ejeep" | "etrike" | null): readonly FaqItem[] {
  if (variant === "trike") return CTRIKE;
  return [...LGU, ...(mode === "etrike" ? [] : EJEEP), ...(mode === "ejeep" ? [] : ETRIKE)];
}

/** One answer is open at a time; a tap on the open one closes it. */
export function nextOpenFaq(open: string | null, tapped: string): string | null {
  return open === tapped ? null : tapped;
}
