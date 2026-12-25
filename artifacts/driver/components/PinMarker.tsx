import React, { useEffect, useState } from "react";
import { Marker, type MapMarkerProps } from "react-native-maps";

/** Long enough for Android to lay a pin out; after this its picture is kept. */
const PIN_DRAW_MS = 500;

/**
 * A marker with our own picture. Android first takes that picture before the
 * pin has a size, so it must be drawn again: on every frame while
 * `tracksViewChanges` is on. That costs power, so it goes off shortly after
 * the pin came, or after `look` last changed.
 */
export function PinMarker({
  look = "",
  tracksViewChanges = false,
  ...marker
}: MapMarkerProps & { look?: string }) {
  const [drawnLook, setDrawnLook] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setDrawnLook(look), PIN_DRAW_MS);
    return () => clearTimeout(timer);
  }, [look]);
  return <Marker {...marker} tracksViewChanges={tracksViewChanges || drawnLook !== look} />;
}
