import { useEffect, useState } from "react";
import { offerSecondsLeft } from "@/lib/trike-home";

type OfferLike = {
  status?: string;
  offerExpiresAt?: string | null;
  matchedAt?: string | null;
} | null | undefined;

/**
 * Seconds left on a "matched" trip offer, ticking every second. Driven by the
 * server's offerExpiresAt (20 s terminal offer, 30 s nearest offer), so the
 * countdown matches the server TTL for whichever mode the offer was made in.
 */
export function useOfferSecondsLeft(trip: OfferLike): number {
  const status = trip?.status;
  const offerExpiresAt = trip?.offerExpiresAt ?? null;
  const matchedAt = trip?.matchedAt ?? null;
  // Lazy first value, so the first frame never shows 0.
  const [seconds, setSeconds] = useState(() =>
    status === "matched" ? offerSecondsLeft({ offerExpiresAt, matchedAt }, Date.now()) : 0,
  );
  useEffect(() => {
    if (status !== "matched") {
      setSeconds(0);
      return;
    }
    const update = () => setSeconds(offerSecondsLeft({ offerExpiresAt, matchedAt }, Date.now()));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [status, offerExpiresAt, matchedAt]);
  return seconds;
}
