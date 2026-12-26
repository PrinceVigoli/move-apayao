/** A tricycle on the roads of Apayao, for every "N min" the app says. */
export const TRIKE_SPEED_KMH = 20;

/** Whole minutes for a way in km, never less than one. */
export function minutesForKm(km: number): number {
  return Math.max(1, Math.round((km / TRIKE_SPEED_KMH) * 60));
}

/** "16 min", "1 h", "1 h 5 min". */
export function minutesText(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`;
}
