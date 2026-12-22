import React from "react";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";

type FeatherName = React.ComponentProps<typeof Feather>["name"];
type MciName = React.ComponentProps<typeof MaterialCommunityIcons>["name"];

/**
 * An icon prop: a Feather name (the default set), or `{ mci: name }` for a
 * MaterialCommunityIcons glyph Feather lacks, such as the vehicle icons from
 * lib/vehicle-icon.
 */
export type IconSpec = FeatherName | { mci: MciName };

/** Draws an IconSpec at the given size and colour. */
export function UiIcon({ icon, size, color }: { icon: IconSpec; size: number; color: string }) {
  return typeof icon === "string" ? (
    <Feather name={icon} size={size} color={color} />
  ) : (
    <MaterialCommunityIcons name={icon.mci} size={size} color={color} />
  );
}
