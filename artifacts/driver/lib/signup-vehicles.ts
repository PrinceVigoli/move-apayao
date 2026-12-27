import type { AppVariant } from "./app-variant";
import { vehicleTypeLabel } from "./vehicle-label";

export interface SignupVehicle {
  value: string;
  label: string;
  seats: number;
}

/**
 * Vehicle types a driver can pick when signing up, per build. The LGU build
 * serves e-jeep and e-trike drivers; the C-trike build only converted trikes.
 * The first entry is the default choice.
 */
export function signupVehiclesFor(variant: AppVariant): SignupVehicle[] {
  if (variant === "trike") {
    return [{ value: "c-trike", label: `${vehicleTypeLabel("c-trike")} (converted)`, seats: 4 }];
  }
  return [
    { value: "e-jeepney", label: vehicleTypeLabel("e-jeepney"), seats: 20 },
    { value: "jeepney", label: vehicleTypeLabel("jeepney"), seats: 12 },
    { value: "e-trike", label: vehicleTypeLabel("e-trike"), seats: 4 },
  ];
}
