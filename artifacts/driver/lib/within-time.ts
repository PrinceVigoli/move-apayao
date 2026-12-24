export const NO_ANSWER_MESSAGE = "No answer yet. Check your signal and try again.";

/** For a request that keeps a sheet or a full-screen box closed to Back until it is answered. */
export const ANSWER_TIMEOUT_MS = 20_000;

/** Fails with a "TimeoutError" after `ms`: on a weak signal the phone itself waits for an answer without end. */
export async function withinTime<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(NO_ANSWER_MESSAGE);
      error.name = "TimeoutError";
      reject(error);
    }, ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

export const isTimeout = (error: unknown) => error instanceof Error && error.name === "TimeoutError";
