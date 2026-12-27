/**
 * The sizes of a ride request on the ride page. A small phone, or larger text,
 * gets its parts closer together, so that the fare, both distances, both places
 * and both answers are in view without scrolling.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */

/** The phone's text size changes all of these. */
export const REQUEST_TEXT = {
  title: { fontSize: 20, lineHeight: 26 },
  payment: { fontSize: 16, lineHeight: 20 },
  label: { fontSize: 12, lineHeight: 15 },
  distance: { fontSize: 20, lineHeight: 24 },
  place: { fontSize: 16, lineHeight: 20 },
} as const;

/** Up to here only: larger, these would push the places and the answers out of view. */
export const REQUEST_TEXT_MAX = { title: 1.3, seconds: 1.2, tile: 1.5 } as const;

export interface RequestSizes {
  /** Above the title, and below "Decline". */
  top: number;
  bottom: number;
  /** The ring with the seconds. */
  ring: number;
  fare: { fontSize: number; lineHeight: number };
  fareMax: number;
  /** Between the parts. */
  gap: number;
  tilePadding: number;
  placesPadding: number;
  placesGap: number;
  /** Between "Accept ride" and "Decline". */
  declineGap: number;
}

export const WIDE: RequestSizes = {
  top: 16,
  bottom: 8,
  ring: 52,
  fare: { fontSize: 40, lineHeight: 46 },
  fareMax: 1.3,
  gap: 12,
  tilePadding: 10,
  placesPadding: 12,
  placesGap: 12,
  declineGap: 24,
};

export const CLOSE: RequestSizes = {
  top: 8,
  bottom: 0,
  ring: 44,
  fare: { fontSize: 34, lineHeight: 36 },
  fareMax: 1.1,
  gap: 8,
  tilePadding: 5,
  placesPadding: 8,
  placesGap: 8,
  declineGap: 16,
};

/** The two buttons (components/ui/Button.tsx): their text fits in them up to twice its size. */
const ACCEPT = 56;
const DECLINE = 48;
const EDGE = 1;

const scaled = (height: number, fontScale: number, max = Infinity) => height * Math.min(fontScale, max);

/** The title with the seconds and the two answers: always in view. The phone's own bar comes on top of it. */
export function fixedHeight(sizes: RequestSizes, fontScale: number): number {
  const title = scaled(REQUEST_TEXT.title.lineHeight, fontScale, REQUEST_TEXT_MAX.title);
  return EDGE + sizes.top + Math.max(sizes.ring, title) + ACCEPT + sizes.declineGap + DECLINE + sizes.bottom;
}

/** What scrolls when there is no room for it. `placeLines`: the lines of the two places together. */
export function middleHeight(sizes: RequestSizes, fontScale: number, placeLines: number): number {
  const { payment, label, distance, place } = REQUEST_TEXT;
  const fare = scaled(sizes.fare.lineHeight, fontScale, sizes.fareMax) + scaled(payment.lineHeight, fontScale);
  const tiles =
    2 * (EDGE + sizes.tilePadding) + scaled(label.lineHeight + distance.lineHeight, fontScale, REQUEST_TEXT_MAX.tile);
  const places =
    2 * (EDGE + sizes.placesPadding) +
    sizes.placesGap +
    scaled(2 * label.lineHeight + placeLines * place.lineHeight, fontScale);
  return fare + tiles + places + 4 * sizes.gap;
}

/** The request may cover the map up to the Back and SOS buttons; `top` is where those end. */
export function requestPanelLimit({ pageHeight, top }: { pageHeight: number; top: number }): number {
  return Math.floor(pageHeight - top);
}

/** `room`: the greatest height of the request without the phone's own bar. */
export function requestSizes({ room, fontScale }: { room: number; fontScale: number }): RequestSizes {
  return fixedHeight(WIDE, fontScale) + middleHeight(WIDE, fontScale, 4) <= room ? WIDE : CLOSE;
}

/** Side by side with the same width. A long one ("about 1.4 km") takes what it needs. */
export function tilesShareEvenly(toPickup: string, trip: string): boolean {
  return Math.max(toPickup.length, trip.length) <= 8;
}
