import React from "react";
import * as Haptics from "expo-haptics";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import type { ServiceChoice } from "@/hooks/useServiceChoice";

const OPTIONS = [
  { value: "ejeep", label: "E-jeep", icon: "calendar" },
  { value: "trike", label: "Trike", icon: "navigation" },
] as const satisfies readonly { value: ServiceChoice; label: string; icon: string }[];

/**
 * E-jeep / Trike switch at the top of the Book tab. A thin wrapper around the
 * shared SegmentedControl (48dp segments); the haptic tick and the
 * "ignore a tap on the selected segment" rule are unchanged.
 */
export function ServiceSwitch({
  value,
  onChange,
}: {
  value: ServiceChoice;
  onChange: (service: ServiceChoice) => void;
}) {
  return (
    <SegmentedControl
      options={OPTIONS}
      value={value}
      accessibilityLabel="Service"
      onChange={(next) => {
        Haptics.selectionAsync();
        onChange(next);
      }}
    />
  );
}
