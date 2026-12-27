import React, { useEffect, useState } from "react";
import { Marker, type MapMarkerProps } from "react-native-maps";
import { besidesName } from "@/lib/lgu-map";
import { drawPin } from "@/lib/pin-draw";

/** The `identifier` that makes a pin open a bubble with its title when tapped (see patches/react-native-maps). */
export const NAME_BUBBLE = "bubble";

/**
 * A marker with our own picture. Android first takes that picture before the
 * pin has a size, so it must be drawn again: on every frame while
 * `tracksViewChanges` is on. That costs power, so it goes off shortly after
 * the pin came, or after `look` last changed (lib/pin-draw.ts). A screen
 * reader reads a marker's title and description, so together they are always
 * its accessibilityLabel. With a `name` a tap also shows them in a bubble;
 * without one nothing opens.
 */
export function PinMarker({
  look = "",
  tracksViewChanges = false,
  name,
  ...marker
}: Omit<MapMarkerProps, "title" | "description" | "identifier"> & { look?: string; name?: string }) {
  const [drawn, setDrawn] = useState<{ look: string; draws: boolean } | null>(null);
  useEffect(() => drawPin((draws) => setDrawn({ look, draws })), [look]);
  return (
    <Marker
      {...marker}
      title={name ?? marker.accessibilityLabel}
      description={name && besidesName(marker.accessibilityLabel, name)}
      identifier={name && NAME_BUBBLE}
      tracksViewChanges={tracksViewChanges || drawn?.look !== look || drawn.draws}
    />
  );
}
