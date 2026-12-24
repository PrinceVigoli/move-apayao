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
}

/** A failure without an HTTP status never got an answer from the server. */
export function failedByNetwork(q: Pick<DataQuery, "isError" | "error">): boolean {
  return q.isError && typeof (q.error as { status?: unknown } | null)?.status !== "number";
}

/**
 * - "fresh": what the server says now. Only this may show "nothing here".
 * - "saved": shown from the phone; it will update when there is signal.
 * - "no_signal": nothing saved, and nothing can load now.
 */
export function dataView(q: DataQuery, deviceOffline: boolean): DataView {
  const noSignal = q.fetchStatus === "paused" || deviceOffline || failedByNetwork(q);
  if (q.data != null) return noSignal ? "saved" : "fresh";
  if (noSignal) return "no_signal";
  return q.isError ? "error" : "loading";
}
