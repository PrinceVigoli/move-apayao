/** How long a mail server gets to recover before the one more try. */
export const SOS_EMAIL_RETRY_MS = 30_000;

/**
 * One e-mail to each address, all at once, so a slow or refused address holds
 * nobody up. One that fails gets one more try, but not when the SOS is closed
 * by then: an alarm about something that is over only frightens. Never throws.
 */
export async function emailEach(
  addresses: readonly string[],
  deps: { send(to: string): Promise<void>; stillOpen(): Promise<boolean>; wait(ms: number): Promise<void> },
): Promise<{ sent: number; failed: number }> {
  const arrives = async (to: string): Promise<boolean> => {
    try {
      await deps.send(to);
      return true;
    } catch {
      return false;
    }
  };
  const mayTryAgain = async (): Promise<boolean> => {
    try {
      await deps.wait(SOS_EMAIL_RETRY_MS);
      return await deps.stillOpen();
    } catch {
      return false;
    }
  };

  const people = new Map<string, string>();
  for (const address of addresses.map((typed) => typed.trim())) {
    if (!people.has(address.toLowerCase())) people.set(address.toLowerCase(), address);
  }
  const arrived = await Promise.all(
    [...people.values()].map(async (to) => (await arrives(to)) || ((await mayTryAgain()) && (await arrives(to)))),
  );
  const sent = arrived.filter(Boolean).length;
  return { sent, failed: arrived.length - sent };
}
