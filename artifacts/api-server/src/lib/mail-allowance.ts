/**
 * All emails go out through one mail account, and that can send only so many
 * in a day. An SOS must always still reach the office by email, so the last
 * ones of each day are kept for it: the ordinary emails (links for a new
 * password, receipts, decisions about drivers) stop before.
 */

/** What Brevo's free plan sends in a day. */
const EMAILS_PER_DAY = 300;
const KEPT_FOR_SOS = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How many ordinary emails a day has, from SMTP_DAILY_LIMIT. A small mail
 * account keeps the half of its emails for an SOS. A value that is no number
 * of emails counts as missing.
 */
export function ordinaryEmailsPerDay(dailyLimit: string | undefined): number {
  const limit = Number(dailyLimit);
  const perDay = Number.isInteger(limit) && limit > 0 ? limit : EMAILS_PER_DAY;
  return perDay - Math.min(KEPT_FOR_SOS, Math.ceil(perDay / 2));
}

/**
 * Of those kept for an SOS: links for a new password of office accounts. Who
 * can't sign in can't help a driver either.
 */
export function officeLinksPerDay(dailyLimit: string | undefined): number {
  return Math.min(20, Math.ceil(ordinaryEmailsPerDay(dailyLimit) / 5));
}

/**
 * Counts the emails of the last 24 hours. `mayGoOut` is asked before an
 * ordinary one, and a yes is counted: there are never more than `perDay`.
 * `wentOut` counts one that goes out in any case. The times are only in the
 * memory of the server: a restart begins to count anew.
 */
export function mailAllowance(perDay: number) {
  let sent: number[] = [];
  const ofTheDay = (now: number) => (sent = sent.filter((at) => at > now - DAY_MS));
  return {
    mayGoOut(now: number): boolean {
      if (ofTheDay(now).length >= perDay) return false;
      sent.push(now);
      return true;
    },
    wentOut(now: number): void {
      ofTheDay(now).push(now);
    },
  };
}
