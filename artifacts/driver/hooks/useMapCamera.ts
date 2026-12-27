import { useEffect, useRef, useState, type RefObject } from "react";
import type { LayoutChangeEvent } from "react-native";
import type MapView from "react-native-maps";
import type { EdgePadding, Region } from "react-native-maps";
import { createMapCamera, isFramed } from "@/lib/map-camera";

const NO_PADDING: EdgePadding = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * The camera of one map; see lib/map-camera.ts. `padding`: the map's own
 * `mapPadding`. Give the view that the map fills its `onLayout`. What it gives
 * back stays the same object.
 */
export function useMapCamera(map: RefObject<MapView | null>, padding: EdgePadding = NO_PADDING) {
  const size = useRef<{ width: number; height: number } | null>(null);
  // The panel may have another size by the time the camera moves.
  const covered = useRef(padding);
  useEffect(() => {
    covered.current = padding;
  });
  const [camera] = useState(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const { show, stop } = createMapCamera<{ region: Region; ms: number }>({
      move: ({ region, ms }, glide) => {
        const takes = glide ? ms : 0;
        map.current?.animateToRegion(region, takes);
        return takes;
      },
      framed: async ({ region }) => {
        const view = map.current;
        if (!view || !size.current) return true;
        const { latitude, longitude, latitudeDelta, longitudeDelta } = region;
        const corners = await Promise.all([
          view.pointForCoordinate({ latitude: latitude - latitudeDelta / 2, longitude: longitude - longitudeDelta / 2 }),
          view.pointForCoordinate({ latitude: latitude + latitudeDelta / 2, longitude: longitude + longitudeDelta / 2 }),
        ]);
        return isFramed(corners, size.current, covered.current);
      },
      setTimer: (run, ms) => {
        timer = setTimeout(run, ms);
      },
      clearTimer: () => clearTimeout(timer),
    });
    return {
      animateToRegion: (region: Region, ms: number) => show({ region, ms }),
      stop,
      onLayout: (e: LayoutChangeEvent) => {
        const { width, height } = e.nativeEvent.layout;
        size.current = width > 0 && height > 0 ? { width, height } : null;
      },
    };
  });
  useEffect(() => () => camera.stop(), [camera]);
  return camera;
}
