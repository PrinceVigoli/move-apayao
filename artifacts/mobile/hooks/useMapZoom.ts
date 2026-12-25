import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/** What it needs of the map (only AppMap knows the map library). */
interface ZoomView {
  getCamera: () => Promise<{ zoom?: number }>;
}

/**
 * The zoom of a map in quarter steps, for what is drawn on the ground but
 * keeps its size on the screen; null until the map told. `measureZoom` asks
 * again: one question at a time, however often the map says it moved.
 */
export function useMapZoom(map: RefObject<ZoomView | null>, wanted: boolean) {
  const [zoom, setZoom] = useState<number | null>(null);
  const asking = useRef(false);
  const again = useRef(false);

  const measureZoom = useCallback(() => {
    again.current = true;
    if (asking.current) return;
    asking.current = true;
    const ask = (): Promise<void> => {
      again.current = false;
      return Promise.resolve()
        .then(() => map.current?.getCamera())
        .then((camera) => {
          if (typeof camera?.zoom === "number") setZoom(Math.round(camera.zoom * 4) / 4);
          return again.current ? ask() : undefined;
        });
    };
    void ask()
      .catch(() => undefined) // the map cannot tell now: the next move asks again
      .finally(() => {
        asking.current = false;
      });
  }, [map]);

  useEffect(() => {
    if (wanted) measureZoom();
  }, [wanted, measureZoom]);

  return { zoom, measureZoom };
}
