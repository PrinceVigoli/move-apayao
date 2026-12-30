import { EMERGENCY_PHONE_KINDS, type EmergencyPhoneKind, type Municipality } from "@workspace/db";
import { numberForTown } from "./office-phone";

/**
 * What waits for the office: the rules that need no database. The counts are
 * in waits-db.ts, the route is routes/waits.ts.
 */

/** A request to delete an account that still has to be done, in the list of the office and in its count. */
export const DELETION_OPEN = ["pending", "reviewing"] as const;

type SavedNumber = { area: string; phone: string };

/** The towns whose drivers can't call the office: neither their own number nor the province's is saved. */
export function townsWithoutOffice(rows: readonly SavedNumber[], towns: readonly Municipality[]): Municipality[] {
  return towns.filter((town) => numberForTown(town, rows) === null);
}

/** Per kind the towns without a number for it. A kind that every town has is left out. */
export function missingEmergencyNumbers(
  rows: readonly (SavedNumber & { kind: EmergencyPhoneKind })[],
  towns: readonly Municipality[],
): { kind: EmergencyPhoneKind; towns: Municipality[] }[] {
  return EMERGENCY_PHONE_KINDS.map((kind) => {
    const ofKind = rows.filter((row) => row.kind === kind);
    return { kind, towns: towns.filter((town) => numberForTown(town, ofKind) === null) };
  }).filter((missing) => missing.towns.length > 0);
}

type Answers<T extends Record<string, () => Promise<unknown>>> = { [K in keyof T]: Awaited<ReturnType<T[K]>> | null };

/**
 * Asks the parts one after the other, because the whole server has only ten
 * connections to the database. A part that fails is null, and the others stay.
 * `budgetMs` is for all of them together: when it is used up, the part that is
 * still running and the ones behind it are null. Never throws.
 */
export async function gather<T extends Record<string, () => Promise<unknown>>>(
  parts: T,
  { budgetMs, failed }: { budgetMs: number; failed(part: string, error: unknown): void },
): Promise<Answers<T>> {
  const names = Object.keys(parts) as (keyof T & string)[];
  const answers = Object.fromEntries(names.map((part) => [part, null])) as Answers<T>;
  const deadline = Date.now() + budgetMs;
  const tooLate = new Error("no answer in time");
  for (const part of names) {
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeIsUp = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(tooLate), Math.max(0, deadline - Date.now()));
      });
      answers[part] = (await Promise.race([parts[part]!(), timeIsUp])) as Answers<T>[typeof part];
    } catch (error) {
      failed(part, error);
      if (error === tooLate) break;
    } finally {
      clearTimeout(timer);
    }
  }
  return answers;
}
