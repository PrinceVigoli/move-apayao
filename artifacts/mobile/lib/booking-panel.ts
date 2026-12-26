/**
 * Rules of the c-trike booking page that need no screen, so they are unit
 * tested with node:test.
 */
import type { PointField } from "./pickup-precision";

/**
 * Which place a tap on the map sets, and whether the green bar says so: only
 * while that place is missing or being changed.
 */
export function mapTap({
  chosen,
  typed,
  pickup,
  dropoff,
}: {
  /** The place that the page has chosen for the next tap. */
  chosen: PointField;
  /** The field that was tapped or typed in, until its place is set. */
  typed: PointField | null;
  /** The place is there. */
  pickup: boolean;
  dropoff: boolean;
}): { sets: PointField; hint: boolean } {
  // The page chooses the pickup only when it is empty or being changed.
  if (chosen === "pickup") return { sets: "pickup", hint: true };
  if (!dropoff || typed === "dropoff") return { sets: "dropoff", hint: true };
  return pickup ? { sets: "dropoff", hint: false } : { sets: "pickup", hint: true };
}

/** What is typed in while the keyboard is open: the panel then shows only that. */
export function typedIn({
  keyboard,
  searched,
  note,
}: {
  keyboard: boolean;
  /** The place that was typed last, until it is set. */
  searched: PointField | null;
  /** The cursor is in the note for the driver. */
  note: boolean;
}): PointField | "note" | null {
  if (!keyboard) return null;
  return note ? "note" : searched;
}

/** Who has moved the list this short ago is still looking at it. */
const JUST_MOVED_MS = 3_000;
/** No finger stays longer: Android does not always say that it is gone (a phone call). */
const HELD_MS = 60_000;
/** The card gets its height right after the price. What changes the list later is a notice. */
const CARD_GROWS_MS = 1_000;

/**
 * The end of the price card can be under the edge of the list: a small phone,
 * large text, a notice. It comes into view once, when the first price for two
 * places is there, and never while the person moves the list or just did.
 */
export function showPriceEnd(scrollToEnd: () => void) {
  let answered: string | null = null;
  let hadFare = false;
  let growsUntil = -Infinity;
  let theirsUntil = -Infinity;
  let finger: "down" | "glides" | null = null;
  const leaveIt = (ms: number) => {
    theirsUntil = Date.now() + ms;
    growsUntil = -Infinity;
  };
  return {
    /** The two places that have an answer, null while there is none. `fare`: it is a price, not a reason why there is none. */
    price(places: string | null, fare: boolean) {
      if (places === answered && (hadFare || !fare)) return;
      answered = places;
      hadFare = fare;
      growsUntil = -Infinity;
      if (places === null || Date.now() < theirsUntil) return;
      growsUntil = Date.now() + CARD_GROWS_MS;
      // It stands still by now, also when Android did not say so (a tap right after a drag).
      finger = null;
      scrollToEnd();
    },
    /** The list or what is in it got another height. */
    resized() {
      if (Date.now() < growsUntil) scrollToEnd();
    },
    /** A finger moves the list. Said only while the card is in it: before that it holds search results. */
    moved() {
      finger = "down";
      leaveIt(HELD_MS);
    },
    /** It let go; the list can glide on. */
    letGo() {
      if (finger !== "down") return;
      finger = "glides";
      leaveIt(JUST_MOVED_MS);
    },
    /** The list stands still. Said after its own run to the end as well: that was not the person. */
    still() {
      if (finger !== "glides") return;
      finger = null;
      leaveIt(JUST_MOVED_MS);
    },
  };
}
