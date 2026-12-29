/**
 * Waits for `work` until `signal` stops. The work itself goes on: others may
 * be waiting for the same.
 */
export function untilStopped<T>(work: T | Promise<T>, signal?: AbortSignal | null): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    // React Native gives no reason.
    const stop = () => reject(signal?.reason ?? Object.assign(new Error("Aborted"), { name: "AbortError" }));
    if (signal?.aborted) stop();
    signal?.addEventListener("abort", stop);
    Promise.resolve(work)
      .then(resolve, reject)
      .finally(() => signal?.removeEventListener("abort", stop));
  });
}

/**
 * Runs a request that is given up after `ms`, or when `outer` stops. Given up
 * for the time, it fails in React Native's own words for a lost connection.
 */
export async function limited<T>(
  ask: (signal: AbortSignal) => Promise<T>,
  ms: number,
  outer?: AbortSignal | null,
): Promise<T> {
  const request = new AbortController();
  const stop = () => request.abort();
  if (outer?.aborted) stop();
  outer?.addEventListener("abort", stop);
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    stop();
  }, ms);
  try {
    return await ask(request.signal);
  } catch (error) {
    if (late) throw new TypeError("Network request failed");
    throw error;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", stop);
  }
}
