import React, { useEffect, useState } from "react";
import { Marker, type MapMarkerProps } from "react-native-maps";

/** Long enough for Android to lay a pin out; after this its picture is kept. */
const PIN_DRAW_MS = 500;

/**
 * A marker with our own picture. Android first takes that picture before the
 * pin has a size, so it must be drawn again: on every frame while
 * `tracksViewChanges` is on. That costs power, so it goes off shortly after
 * the pin came, or after `look` last changed. A screen reader reads a
 * marker's title, so that is always its accessibilityLabel (patches/ keeps
 * Google from showing the title in a bubble).
 */
export function PinMarker({
  look = "",
  tracksViewChanges = false,
  ...marker
}: Omit<MapMarkerProps, "title" | "description"> & { look?: string }) {
  const [drawnLook, setDrawnLook] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setDrawnLook(look), PIN_DRAW_MS);
    return () => clearTimeout(timer);
  }, [look]);
  return (
    <Marker {...marker} title={marker.accessibilityLabel} tracksViewChanges={tracksViewChanges || drawnLook !== look} />
  );
}
