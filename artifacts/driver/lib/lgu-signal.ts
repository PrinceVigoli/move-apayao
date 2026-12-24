/**
 * What an LGU screen may show about data it asked for.
 *
 * Without signal React Query pauses a request: it is neither loading nor an
 * error, and it has no data. A paused request must never look like "loading"
 * or like "nothing here". Pure, so it runs under node:test.
 */
export type DataView = "fresh" | "saved" | "no_signal" | "loading" | "error";

export interface DataQuery {
  data: unknown;
  isError: boolean;
  error: unknown;
  fetchStatus: "fetching" | "paused" | "idle";
  /** Why the last try of the request under way failed. */
  failureReason?: unknown;
}

/** An error with an HTTP status is an answer from the server. */
const answered = (error: unknown) => typeof (error as { status?: unknown } | null | undefined)?.status === "number";

/** A failure without an HTTP status never got an answer from the server. */
export function failedByNetwork(q: Pick<DataQuery, "isError" | "error">): boolean {
  return q.isError && !answered(q.error);
}

/** On a weak signal the phone itself waits for an answer for minutes. */
export const NO_ANSWER_MS = 12_000;

/** `late`: the request started more than `NO_ANSWER_MS` ago. Until its answer comes, that is no signal. */
export function noAnswerYet(q: Pick<DataQuery, "fetchStatus" | "failureReason">, late: boolean): boolean {
  return late && q.fetchStatus === "fetching" && !answered(q.failureReason);
}

/**
 * - "fresh": what the server says now. Only this may show "nothing here".
 * - "saved": shown from the phone; it will update when there is signal.
 * - "no_signal": nothing saved, and nothing can load now.
 */
export function dataView(q: DataQuery, offline: boolean): DataView {
  const noSignal = q.fetchStatus === "paused" || offline || failedByNetwork(q);
  if (q.data != null) return noSignal ? "saved" : "fresh";
  if (noSignal) return "no_signal";
  return q.isError ? "error" : "loading";
}

/** Without signal, each new try starts as "loading". It is still "no signal" until something is known. */
export function heldView(last: DataView | null, next: DataView): DataView {
  return last === "no_signal" && next === "loading" ? "no_signal" : next;
}

/**
 * How soon to ask again after a request that got no answer. React Query asks
 * again by itself only when the phone reports that its signal is back, and
 * with a weak signal it may never have reported it gone.
 */
export function noAnswerRetryMs(state: { data: unknown; status: string; error: unknown }): number | false {
  const failed = state.status === "error" && failedByNetwork({ isError: true, error: state.error });
  return state.data == null && failed ? 15_000 : false;
}
