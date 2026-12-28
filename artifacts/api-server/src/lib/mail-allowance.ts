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

/** How many ordinary emails a day has, from SMTP_DAILY_LIMIT. A value that leaves none of them counts as missing. */
export function ordinaryEmailsPerDay(dailyLimit: string | undefined): number {
  const limit = Number(dailyLimit);
  return (Number.isInteger(limit) && limit > KEPT_FOR_SOS ? limit : EMAILS_PER_DAY) - KEPT_FOR_SOS;
}

/**
 * Asked before each ordinary email: may it still go out? A yes is counted, so
 * that there are never more than `perDay` in any 24 hours. The times are only
 * in the memory of the server: a restart begins to count anew.
 */
export function mailAllowance(perDay: number): (now: number) => boolean {
  let sent: number[] = [];
  return (now) => {
    sent = sent.filter((at) => at > now - DAY_MS);
    if (sent.length >= perDay) return false;
    sent.push(now);
    return true;
  };
}
