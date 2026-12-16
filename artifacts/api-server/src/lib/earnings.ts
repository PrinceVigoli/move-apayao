/**
 * Driver earnings by Manila day, from two sources: completed app trips and
 * completed walk-ups (Part 11: walk-ups count in earnings as their own
 * source, "C-Trike/E-Trike (walk-up)").
 */

export interface SourceDay {
  date: string;
  count: number;
  total: number;
}

export interface EarningDay {
  date: string;
  /** App trips plus walk-ups. */
  tripCount: number;
  /** Fares of app trips plus walk-up fares. */
  totalEarnings: number;
  avgFare: number;
  walkUpCount: number;
  walkUpEarnings: number;
}

const centavos = (value: number) => Math.round(value * 100) / 100;

/** Merges per-day app-trip and walk-up totals, ordered by date. */
export function mergeEarningDays(app: readonly SourceDay[], walkUps: readonly SourceDay[]): EarningDay[] {
  const days = new Map<string, EarningDay>();
  const day = (date: string) => {
    let entry = days.get(date);
    if (!entry) {
      entry = { date, tripCount: 0, totalEarnings: 0, avgFare: 0, walkUpCount: 0, walkUpEarnings: 0 };
      days.set(date, entry);
    }
    return entry;
  };
  for (const row of app) {
    const entry = day(row.date);
    entry.tripCount += row.count;
    entry.totalEarnings += Number(row.total);
  }
  for (const row of walkUps) {
    const entry = day(row.date);
    entry.tripCount += row.count;
    entry.totalEarnings += Number(row.total);
    entry.walkUpCount += row.count;
    entry.walkUpEarnings += Number(row.total);
  }
  return [...days.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((entry) => ({
      ...entry,
      totalEarnings: centavos(entry.totalEarnings),
      walkUpEarnings: centavos(entry.walkUpEarnings),
      avgFare: entry.tripCount > 0 ? centavos(entry.totalEarnings / entry.tripCount) : 0,
    }));
}
