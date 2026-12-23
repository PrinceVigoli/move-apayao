import type { ServiceChoice } from "./service-choice";
import type { VehicleIconName } from "./vehicle-icon";

export interface HomeServiceCard {
  service: ServiceChoice;
  title: string;
  description: string;
  href: "/ejeep" | "/etrike" | "/ctrike";
  icon: VehicleIconName;
}

export const HOME_SERVICE_CARDS: readonly HomeServiceCard[] = [
  { service: "ejeep", title: "E-jeep", description: "Timetable · LGU", href: "/ejeep", icon: "jeepney" },
  { service: "etrike", title: "E-trike", description: "Hop on · LGU", href: "/etrike", icon: "rickshaw-electric" },
  { service: "ctrike", title: "C-trike", description: "Ride now · Private", href: "/ctrike", icon: "rickshaw" },
];

export function homeCardAccessibilityLabel(
  card: HomeServiceCard,
  lastUsed: ServiceChoice | null,
): string {
  const base = `${card.title}. ${card.description.replace(" · ", ", ")}`;
  return lastUsed === card.service ? `${base}. Last used` : base;
}
