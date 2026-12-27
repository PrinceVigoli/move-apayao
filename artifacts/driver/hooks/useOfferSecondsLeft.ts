import { useEffect, useState } from "react";
import { serverOfferSeconds } from "@/lib/old-server";
import { offerClock } from "@/lib/ride-offer";

type OfferLike = {
  id?: number;
  status?: string;
  offerExpiresAt?: string | null;
  matchedAt?: string | null;
  offerSecondsLeft?: number | null;
} | null | undefined;

/**
 * Seconds left on a "matched" trip offer, ticking every second. The server says
 * how many there were at `answeredAt` (the query's dataUpdatedAt), and the
 * phone counts on from there (lib/ride-offer.ts offerClock). An old server does
 * not say it; then the offer's length is the server's (offerExpiresAt minus
 * matchedAt) and the time it has run is measured since the app first saw it. So
 * a phone clock set wrong neither ends the offer at once nor stretches it.
 */
export function useOfferSecondsLeft(trip: OfferLike, answeredAt: number): number {
  const id = trip?.id ?? 0;
  const status = trip?.status;
  const offerExpiresAt = trip?.offerExpiresAt ?? null;
  const matchedAt = trip?.matchedAt ?? null;
  const offerSecondsLeft = trip ? serverOfferSeconds(trip) : null;
  // Lazy first value, so the first frame never shows 0.
  const [seconds, setSeconds] = useState(() =>
    status === "matched"
      ? offerClock.secondsLeft({ id, offerExpiresAt, matchedAt, offerSecondsLeft }, Date.now(), answeredAt)
      : 0,
  );
  useEffect(() => {
    if (status !== "matched") {
      setSeconds(0);
      return;
    }
    const update = () =>
      setSeconds(offerClock.secondsLeft({ id, offerExpiresAt, matchedAt, offerSecondsLeft }, Date.now(), answeredAt));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [id, status, offerExpiresAt, matchedAt, offerSecondsLeft, answeredAt]);
  return seconds;
}
