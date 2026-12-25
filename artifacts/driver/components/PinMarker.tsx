import React, { useEffect, useState } from "react";
import { Marker, type MapMarkerProps } from "react-native-maps";
import { besidesName } from "@/lib/lgu-map";

/** Long enough for Android to lay a pin out; after this its picture is kept. */
const PIN_DRAW_MS = 500;

/** The `identifier` that makes a pin open a bubble with its title when tapped (see patches/react-native-maps). */
export const NAME_BUBBLE = "bubble";

/**
 * A marker with our own picture. Android first takes that picture before the
 * pin has a size, so it must be drawn again: on every frame while
 * `tracksViewChanges` is on. That costs power, so it goes off shortly after
 * the pin came, or after `look` last changed. A screen reader reads a
 * marker's title and description, so together they are always its
 * accessibilityLabel. With a `name` a tap also shows them in a bubble;
 * without one nothing opens.
 */
export function PinMarker({
  look = "",
  tracksViewChanges = false,
  name,
  ...marker
}: Omit<MapMarkerProps, "title" | "description" | "identifier"> & { look?: string; name?: string }) {
  const [drawnLook, setDrawnLook] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setDrawnLook(look), PIN_DRAW_MS);
    return () => clearTimeout(timer);
  }, [look]);
  return (
    <Marker
      {...marker}
      title={name ?? marker.accessibilityLabel}
      description={name && besidesName(marker.accessibilityLabel, name)}
      identifier={name && NAME_BUBBLE}
      tracksViewChanges={tracksViewChanges || drawnLook !== look}
    />
  );
}
