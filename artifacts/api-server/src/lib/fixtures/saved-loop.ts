import type { FixedLoopStop } from "@workspace/db";
import { encodePolyline } from "../road-match";

/**
 * Test support only: a made-up e-jeep loop shaped like the real one. The first
 * 2 km from the market are driven both ways; after that the way out goes round
 * the north (Payanan Road) and the way back round the south (the highway).
 * Places are given in metres east and north of `origin`.
 */
export type Place = { lat: number; lon: number };

const METRES_PER_DEGREE = (Math.PI / 180) * 6_371_000;

export function placesFrom(origin: Place) {
  return (eastM: number, northM: number): Place => ({
    lat: origin.lat + northM / METRES_PER_DEGREE,
    lon: origin.lon + eastM / (METRES_PER_DEGREE * Math.cos((origin.lat * Math.PI) / 180)),
  });
}

export type StopKey = "pudtol_market" | "dagupan_gym" | "luna_nhs" | "capitol" | "asc" | "tumog_nhs";
export const ALL_STOPS: readonly StopKey[] = ["pudtol_market", "dagupan_gym", "luna_nhs", "capitol", "asc", "tumog_nhs"];

export const polylineOf = (places: Place[]) => encodePolyline(places.map((p) => [p.lat, p.lon]), 5);

export function savedLoop(origin: Place) {
  const at = placesFrom(origin);
  /** Market, junction, north corner, bend, ASC, Tumog, south bend, junction, market. */
  const road = [
    at(0, 0), at(0, 2000), at(1000, 5000), at(5000, 6000), at(8000, 5000),
    at(8000, 3000), at(4000, 1500), at(0, 2000), at(0, 0),
  ];
  const pins: Record<StopKey, Place> = {
    pudtol_market: at(-15, 0),
    dagupan_gym: at(20, 1000),
    luna_nhs: at(980, 5020),
    capitol: at(7400, 5230),
    asc: at(8010, 5000),
    tumog_nhs: at(8030, 3000),
  };
  const names: Record<StopKey, string> = {
    pudtol_market: "Pudtol Public Market", dagupan_gym: "Dagupan Gym", luna_nhs: "Luna NHS",
    capitol: "Apayao Provincial Capitol", asc: "Apayao State College", tumog_nhs: "Tumog NHS",
  };
  /** The two stop lists with map pins only for `pinned`, as 4 stops have none in production. */
  const stops = (pinned: readonly StopKey[] = ["capitol", "asc"]) => {
    const list = (keys: StopKey[]): FixedLoopStop[] =>
      keys.map((key) => (pinned.includes(key) ? { key, name: names[key], ...pins[key] } : { key, name: names[key] }));
    return {
      outboundStops: list(["pudtol_market", "dagupan_gym", "luna_nhs", "capitol", "asc"]),
      returnStops: list(["asc", "tumog_nhs", "dagupan_gym", "pudtol_market"]),
    };
  };
  return { at, road, pins, stops, polyline: polylineOf(road) };
}
