/**
 * What the phone says while an e-jeep or e-trike driver drives: that people
 * are ahead or here, never who. Each sentence comes once, and only about now:
 * what the phone could not say at the time is not said later.
 *
 * Pure (no React Native import) so it runs under node:test.
 */
import type { FixedLoopRun } from "@workspace/api-client-react";
import { bookedPoint, isNear, metres, type BookedPlace } from "./booked-near";
import { peopleIn, type SheetBooking } from "./ejeep-home";
import { SAME_PLACE_M, type WaitingAhead } from "./etrike-route-view";
import { metersAhead, metresInFront } from "./lgu-map";
import type { MapPoint } from "./map-region";
import type { DeviceVoice } from "./nav-voice-core";
import { distanceM } from "./navigation";
import { peopleText } from "./people-text";

/** "… ahead" is said from this near. */
const AHEAD_M = 300;
/** A place on the e-trike's loop can be said again once it was further away than this... */
const AWAY_M = 600;
/** ...or the e-trike was this near... */
const REACHED_M = 60;
/** ...and has left it. */
const LEFT_M = 90;
/** The sentence stays on the map this long. */
export const SAID_MS = 8_000;

/** Older than this, the position may be somewhere else by now. */
const FIX_FRESH_MS = 15_000;

/**
 * Whether the position on the map is one of now. `fixAtMs`: when it came, null
 * if that was before the app was last in front. While the vehicle stands, only
 * the background task still gets positions (`taskAtMs`).
 */
export function isFresh(i: { fixAtMs: number | null; taskAtMs: number | null; nowMs: number }): boolean {
  if (i.fixAtMs === null) return false;
  return [i.fixAtMs, i.taskAtMs].some((at) => at !== null && at <= i.nowMs && i.nowMs - at <= FIX_FRESH_MS);
}

// --- E-jeep --------------------------------------------------------------------------------------

/** Booking numbers. */
export interface EjeepTold {
  ahead: readonly number[];
  here: readonly number[];
  /** Of `here`: the card opened in silence away from the place they booked. At that place it is said. */
  elsewhere: readonly number[];
}

export const NOTHING_TOLD: EjeepTold = { ahead: [], here: [], elsewhere: [] };

export interface EjeepVoice<B extends SheetBooking> {
  /** The app is in front, with a position of now. */
  ready: boolean;
  run: Pick<FixedLoopRun, "status" | "stops" | "currentStopIndex"> | null;
  reservations: readonly B[];
  /** The road; null when only dashes are known. */
  line: readonly MapPoint[] | null;
  me: MapPoint | null;
  places: readonly BookedPlace<B>[];
  /** The bookings the card opened for by itself. */
  opened: readonly number[];
}

/** One booking for four people is one booked passenger. */
const bookedSentence = (bookings: readonly SheetBooking[], where: "ahead" | "here") =>
  `Booked passenger${bookings.length === 1 ? "" : "s"} ${where}. ${peopleText(peopleIn(bookings))}.`;

const added = (ids: readonly number[], bookings: readonly SheetBooking[]) => [
  ...new Set([...ids, ...bookings.map(({ id }) => id)]),
];

/** Everyone who booked at the nearest place that is still in front, while it is near enough to say so. */
function nearestAhead<B extends SheetBooking>(i: EjeepVoice<B>): B[] {
  const { run, me, line } = i;
  if (!run || !me) return [];
  const waiting = i.reservations.flatMap((booking) => {
    if (booking.status !== "confirmed" || booking.pickupIndex < run.currentStopIndex) return [];
    const at = bookedPoint(booking, run.stops);
    const m = at && metresInFront(metersAhead(line, me, at));
    return at && m !== null ? [{ booking, at, m }] : [];
  });
  if (waiting.length === 0) return [];
  const first = waiting.reduce((a, b) => (b.m < a.m ? b : a));
  if (first.m > AHEAD_M) return [];
  return waiting.filter(({ at }) => metres(at, first.at) <= SAME_PLACE_M).map(({ booking }) => booking);
}

/** The next memory, and the sentence to say now. */
export function ejeepVoiceStep<B extends SheetBooking>(
  told: EjeepTold,
  i: EjeepVoice<B>,
): { told: EjeepTold; say: string | null } {
  const speaks = i.ready && i.me !== null && i.run?.status === "on_route";
  const card = i.places.filter(({ m, booking: { id } }) => isNear(m) && i.opened.includes(id));
  const isNew = ({ booking: { id }, atPlace }: BookedPlace<B>) =>
    !told.here.includes(id) || (atPlace && told.elsewhere.includes(id));
  if (card.some(isNew)) {
    // Someone who hopped on and was not marked is still on the card, but not waiting here.
    const onCard = card.filter((place) => place.atPlace || isNew(place));
    const here = onCard.map(({ booking }) => booking);
    const done = speaks ? here : onCard.filter(({ atPlace }) => atPlace).map(({ booking }) => booking);
    const away = here.filter((booking) => !done.includes(booking));
    return {
      told: {
        ahead: added(told.ahead, done),
        here: added(told.here, here),
        elsewhere: added(told.elsewhere, away).filter((id) => !done.some((booking) => booking.id === id)),
      },
      say: speaks ? bookedSentence(here, "here") : null,
    };
  }
  // Beside a passenger without an answer, "ahead" would sound as if it was about them.
  const ahead = speaks && !card.some(({ atPlace }) => atPlace) ? nearestAhead(i) : [];
  if (ahead.every(({ id }) => told.ahead.includes(id))) return { told, say: null };
  return { told: { ...told, ahead: added(told.ahead, ahead) }, say: bookedSentence(ahead, "ahead") };
}

// --- E-trike -------------------------------------------------------------------------------------

/** A place on the loop that was said. */
export interface ToldPlace extends Pick<WaitingAhead, "stopId" | "at"> {
  /** The e-trike was there. */
  reached: boolean;
}

export interface EtrikeVoice {
  /** The app is in front, with a position of now. */
  ready: boolean;
  me: MapPoint | null;
  /** null: not known at the moment. */
  nextStopId: number | null;
  /** Null: nobody, or the driver takes nobody now. */
  ahead: WaitingAhead | null;
}

/** The next memory, and the sentence to say now. */
export function etrikeVoiceStep(
  told: readonly ToldPlace[],
  i: EtrikeVoice,
): { told: readonly ToldPlace[]; say: string | null } {
  const { ready, me, nextStopId, ahead } = i;
  const thisLap = told.flatMap((place) => {
    // With another stop next, the e-trike went past it.
    if (nextStopId !== null && place.stopId !== nextStopId) return [];
    if (!ready || !me) return [place];
    const m = distanceM({ lat: me.latitude, lon: me.longitude }, place.at);
    if (m > (place.reached ? LEFT_M : AWAY_M)) return [];
    return [{ ...place, reached: place.reached || m <= REACHED_M }];
  });
  const isNew =
    ready && ahead !== null && ahead.m <= AHEAD_M && !thisLap.some(({ at }) => distanceM(at, ahead.at) <= SAME_PLACE_M);
  if (!isNew) return { told: thisLap, say: null };
  return {
    told: [...thisLap, { stopId: ahead.stopId, at: ahead.at, reached: false }],
    say: `${peopleText(ahead.count)} waiting ahead.`,
  };
}

// --- The phone's voice -----------------------------------------------------------------------------

/**
 * Says one sentence at a time. `canSpeak` may take a moment, while the phone
 * reads the switch or starts its speech: only the newest sentence waits for it.
 */
export function speaker(phone: {
  canSpeak: () => Promise<boolean>;
  /** The app is in front. */
  inFront: () => boolean;
  /** It ends a sentence that is still being said. */
  speak: (text: string) => void;
  stop: () => void;
}): { say: (text: string) => Promise<void>; hush: () => void } {
  let turn = 0;
  return {
    say: async (text) => {
      turn += 1;
      const mine = turn;
      if ((await phone.canSpeak()) && mine === turn && phone.inFront()) phone.speak(text);
    },
    hush: () => {
      turn += 1;
      phone.stop();
    },
  };
}

const SWITCH_KEY = "moveapayao.lguVoice";

/** The switch "Voice" in Profile: on at first, kept on the phone. */
export function voiceSwitch(storage: {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
}) {
  let on = true;
  let touched = false;
  let loading: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const show = (next: boolean) => {
    on = next;
    for (const listener of listeners) listener();
  };
  return {
    isOn: () => on,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Read once. */
    load: () =>
      (loading ??= storage
        .getItem(SWITCH_KEY)
        .catch(() => null)
        .then((kept) => {
          if (!touched && kept === "0") show(false);
        })),
    set: (next: boolean) => {
      touched = true;
      show(next);
      void storage.setItem(SWITCH_KEY, next ? "1" : "0").catch(() => undefined);
    },
  };
}

const LOOKUPS = 3;
const LOOK_AGAIN_MS = 1_500;

/** Whether the phone has an English voice. Right after the start its speech may list none yet, so it is asked again. */
export function englishVoice(voices: () => Promise<readonly DeviceVoice[]>, wait: (ms: number) => Promise<void>) {
  let found = false;
  let looking: Promise<boolean> | null = null;
  const look = async () => {
    for (let left = LOOKUPS; !found && left > 0; left -= 1) {
      const list = await voices().catch(() => []);
      found = list.some(({ language }) => /^eng?([-_]|$)/i.test(language));
      if (!found && left > 1) await wait(LOOK_AGAIN_MS);
    }
    looking = null;
    return found;
  };
  return {
    /** It was found already. */
    isKnown: () => found,
    has: () => (found ? Promise.resolve(true) : (looking ??= look())),
  };
}
