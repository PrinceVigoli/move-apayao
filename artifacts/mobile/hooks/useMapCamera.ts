import { useEffect, useRef, useState, type RefObject } from "react";
import { createMapCamera, isFramed, isUncovered, type MapCamera } from "@/lib/map-camera";
import {
  cameraMove,
  moveCorners,
  usableInsets,
  type CameraTarget,
  type LatLng,
  type MapInsets,
  type MapRegion,
  type MapSize,
} from "@/lib/map-focus";

const MOVE_MS = 500;

/** What it needs of the map (only AppMap knows the map library). */
interface CameraView {
  animateToRegion: (region: MapRegion, ms: number) => void;
  fitToCoordinates: (points: LatLng[], options: { edgePadding: MapInsets; animated: boolean }) => void;
  animateCamera: (camera: { center: LatLng }, options: { duration: number }) => void;
  /** Where the map draws a place, from its own top left. */
  pointForCoordinate: (place: LatLng) => Promise<{ x: number; y: number }>;
}

/** The camera of one map; see lib/map-camera.ts. It fits a focus in the part that `insets` leave free. */
export function useMapCamera(
  map: RefObject<CameraView | null>,
  size: MapSize | null,
  insets: MapInsets,
  /** How high the credit and the round button stand in there. */
  foot: number,
): MapCamera<CameraTarget> {
  // The sheet may have another size by the time the camera moves.
  const latest = useRef({ size, insets, foot });
  useEffect(() => {
    latest.current = { size, insets, foot };
  });
  const [camera] = useState(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const plan = (focus: CameraTarget) => {
      const { size, insets, foot } = latest.current;
      if (!size) return null;
      const free = usableInsets(insets, size);
      const move = cameraMove(focus, size, free, foot);
      return move && { move, size, free, foot };
    };
    return createMapCamera<CameraTarget>({
      move: (focus, glide) => {
        const ms = glide ? MOVE_MS : 0;
        const move = plan(focus)?.move;
        if (move?.type === "region") map.current?.animateToRegion(move.region, ms);
        if (move?.type === "pan") map.current?.animateCamera({ center: move.point }, { duration: ms });
        if (move?.type === "fit") {
          const { edge } = move;
          map.current?.fitToCoordinates(move.corners, {
            edgePadding: { top: edge, right: edge, bottom: edge, left: edge },
            animated: glide,
          });
        }
        return ms;
      },
      framed: async (focus, ifCovered) => {
        const view = map.current;
        const now = plan(focus);
        if (!view || !now) return true;
        const [southWest, northEast] = moveCorners(now.move);
        const corners = await Promise.all([view.pointForCoordinate(southWest), view.pointForCoordinate(northEast)]);
        const edge = now.move.type === "fit" ? now.move.edge : 0;
        const { top, right, bottom, left } = now.free;
        const covered = { top: top + edge, right: right + edge, bottom: bottom + edge, left: left + edge };
        const also = focus.type === "pan" && focus.also ? [await view.pointForCoordinate(focus.also)] : [];
        const clear = { ...covered, bottom: covered.bottom + now.foot };
        return (
          isFramed(corners, now.size, covered) ||
          (ifCovered && [corners[0], ...also].every((place) => isUncovered(place, now.size, clear)))
        );
      },
      setTimer: (run, ms) => {
        timer = setTimeout(run, ms);
      },
      clearTimer: () => clearTimeout(timer),
    });
  });
  useEffect(() => () => camera.stop(), [camera]);
  return camera;
}
