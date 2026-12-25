import { onlineManager } from "@tanstack/react-query";

/**
 * How long the spinner of a pulled list turns: until the work is done, or
 * until there is no signal. React Query then holds the request back until the
 * signal returns, and its promise stays open all that time.
 */
export function doneOrOffline(work: Promise<unknown>): Promise<unknown> {
  let unsubscribe = () => {};
  const noSignal = new Promise<void>((resolve) => {
    unsubscribe = onlineManager.subscribe((online) => {
      if (!online) resolve();
    });
    if (!onlineManager.isOnline()) resolve();
  });
  return Promise.race([work.catch(() => undefined), noSignal]).finally(() => unsubscribe());
}
