import type { MapRegion } from "./map-region";

/**
 * Moves a map's camera and makes sure it gets there.
 *
 * On Android a change of the map's padding stops a move that is under way:
 * react-native-maps then sets the camera to where it is at that moment. And
 * React Native runs a camera command before the padding of the same frame. So
 * a map could stay where it opened (hills in the middle of the province)
 * while the driver's position was known and buttons under it changed.
 *
 * Pure (no React Native import) so it runs under node:test;
 * hooks/useMapCamera.ts connects it to a map.
 */

/** After a move should have ended: time for the map to say what it shows. */
export const CAMERA_CHECK_MS = 400;
export const CAMERA_TRIES = 3;

/** Whether the map shows `want`: a map fits a region in, so one of its sides is about as long. */
export function showsRegion(shown: MapRegion | null, want: MapRegion): boolean {
  if (!shown) return false;
  const zoom = Math.min(shown.latitudeDelta / want.latitudeDelta, shown.longitudeDelta / want.longitudeDelta);
  return (
    zoom >= 0.5 &&
    zoom <= 2 &&
    Math.abs(shown.latitude - want.latitude) <= shown.latitudeDelta * 0.3 &&
    Math.abs(shown.longitude - want.longitude) <= shown.longitudeDelta * 0.3
  );
}

interface CameraDeps {
  move: (region: MapRegion, ms: number) => void;
  setTimer: (run: () => void, ms: number) => void;
  clearTimer: () => void;
}

export interface MapCamera {
  animateToRegion: (region: MapRegion, ms: number) => void;
  /** The map came to rest. After a finger moved it, it stays where it is. */
  shown: (region: MapRegion, byFinger: boolean) => void;
  stop: () => void;
}

export function createMapCamera(deps: CameraDeps): MapCamera {
  let last: MapRegion | null = null;
  return {
    animateToRegion(region, ms) {
      let triesLeft = CAMERA_TRIES;
      const move = () => {
        deps.clearTimer();
        deps.move(region, ms);
        deps.setTimer(() => {
          if (triesLeft === 0 || showsRegion(last, region)) return;
          triesLeft -= 1;
          move();
        }, ms + CAMERA_CHECK_MS);
      };
      move();
    },
    shown(region, byFinger) {
      last = region;
      if (byFinger) deps.clearTimer();
    },
    stop: deps.clearTimer,
  };
}
