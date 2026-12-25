import { useCallback, useEffect, useState, type RefObject } from "react";
import type MapView from "react-native-maps";
import type { Region } from "react-native-maps";
import { createMapCamera, type MapCamera } from "@/lib/map-camera";

/** The camera of one map; see lib/map-camera.ts. Give the map its `onRegionChangeComplete`. */
export function useMapCamera(map: RefObject<MapView | null>): Pick<MapCamera, "animateToRegion" | "stop"> & {
  onRegionChangeComplete: (region: Region, details?: { isGesture?: boolean }) => void;
} {
  const [camera] = useState(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return createMapCamera({
      move: (region, ms) => map.current?.animateToRegion(region, ms),
      setTimer: (run, ms) => {
        timer = setTimeout(run, ms);
      },
      clearTimer: () => clearTimeout(timer),
    });
  });
  useEffect(() => () => camera.stop(), [camera]);
  const onRegionChangeComplete = useCallback(
    (region: Region, details?: { isGesture?: boolean }) => camera.shown(region, details?.isGesture === true),
    [camera],
  );
  return { animateToRegion: camera.animateToRegion, stop: camera.stop, onRegionChangeComplete };
}
