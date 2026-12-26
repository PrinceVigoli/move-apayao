import { useEffect, useState } from "react";
import { NO_TRAIL, trailStep } from "@/lib/lgu-map";
import type { MapPoint } from "@/lib/map-region";

/** Where the vehicle came from, so which way it drives on a road used both ways. Null: not known yet. */
export function useCameFrom(me: MapPoint | null): MapPoint | null {
  const [trail, setTrail] = useState(NO_TRAIL);
  const next = trailStep(trail, me);
  useEffect(() => {
    if (next !== trail) setTrail(next);
  }, [next, trail]);
  return next.from;
}
