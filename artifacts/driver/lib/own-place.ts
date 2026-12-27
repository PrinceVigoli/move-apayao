import { distanceMeters } from "./cancel-reasons";
import { withinTime } from "./within-time";

/**
 * Where the driver is, for a page that asks the phone each time it comes into
 * view. Pure, so it runs under node:test; hooks/useLocation.ts is the phone.
 */
export interface Place {
  lat: number;
  lon: number;
}

/** The position of a parked phone wanders by some metres. Distances are shown in steps of 100 m. */
const SAME_PLACE_M = 50;

/** The place to go on with after a reading. At the same place no list loads and no map moves again. */
export function nextPlace(known: Place | null, read: Place): Place {
  return known && distanceMeters(known, read) < SAME_PLACE_M ? known : read;
}

/** Without a fix Android takes up to half a minute to say so. */
const FIX_WAIT_MS = 8_000;

/** What a reading needs from the phone. `ask`: Android may put a question to the driver. */
export interface PlacePhone {
  granted: (ask: boolean) => Promise<boolean>;
  current: (ask: boolean) => Promise<Place>;
}

/**
 * Reads the place, one reading at a time. Only the first may ask the driver
 * something: a question of Android covers the page, and a page that comes back
 * reads again. A reading that fails finds nothing, so the last good place
 * stays; a late one is not waited for, but it still counts.
 */
export function placeReader(phone: PlacePhone, found: (place: Place) => void): () => Promise<void> {
  let first = true;
  let running: Promise<void> | null = null;
  const read = async (ask: boolean) => {
    if (!(await phone.granted(ask))) throw new Error("Location permission denied. Showing Apayao area.");
    await withinTime(phone.current(ask).then(found), FIX_WAIT_MS);
  };
  return () => {
    running ??= read(first).finally(() => {
      running = null;
    });
    first = false;
    return running;
  };
}
