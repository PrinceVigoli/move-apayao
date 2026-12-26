import { useEffect, useRef, useState } from "react";
import type { FixedLoopReservation } from "@workspace/api-client-react";
import {
  CLOSED_CARD,
  HOP_QUIET_MS,
  askFor,
  cardShown,
  cardStep,
  closeForLater,
  type BookedPlace,
} from "@/lib/booked-near";

/** The booked passenger card: who it shows now. Its rules: lib/booked-near.ts. */
export function useBookedCard(places: readonly BookedPlace[]): {
  shown: BookedPlace<FixedLoopReservation>[];
  /** The bookings it opened for by itself. */
  opened: readonly number[];
  /** The driver opens it for these bookings. */
  ask: (ids: readonly number[]) => void;
  later: () => void;
  /** "+ 1" or "− 1" was tapped: do not open right now. */
  holdBack: () => void;
} {
  const [state, setState] = useState(CLOSED_CARD);
  const [quiet, setQuiet] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const next = cardStep(state, places, quiet);
  useEffect(() => {
    if (next !== state) setState(next);
  }, [next, state]);
  const shown = cardShown(next, places);

  return {
    shown,
    opened: next.open,
    ask: (ids) => setState(askFor(next, ids)),
    later: () =>
      setState(
        closeForLater(
          next,
          shown.map(({ booking }) => booking.id),
        ),
      ),
    holdBack: () => {
      setQuiet(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setQuiet(false), HOP_QUIET_MS);
    },
  };
}
