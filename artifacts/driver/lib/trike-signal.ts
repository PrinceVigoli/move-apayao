import { failedByNetwork, noAnswerYet, NO_ANSWER_MS, type DataQuery } from "./lgu-signal";

/**
 * "No signal" on the C-trike Home, by the rule of the LGU app: the phone has no
 * internet, a request did not reach the server, or it has waited NO_ANSWER_MS.
 * It ends with the server's next answer. Pure, so it runs under node:test.
 */
export interface AskedQuery extends DataQuery {
  dataUpdatedAt: number;
  errorUpdatedAt: number;
}

export interface SignalInput {
  /** The phone itself has no internet. */
  offline: boolean;
  /** A request waits for its answer. */
  asking: boolean;
  /** For each request when it last ended (0: never), and whether the server answered. */
  ended: readonly { at: number; answered: boolean }[];
}

export interface SignalWatch extends SignalInput {
  /** Waiting for an answer since then. */
  askedAt: number | null;
  /** Until then the line is known to be slow, not gone. */
  slowUntil: number;
  lost: boolean;
}

/**
 * How long an answer that came late keeps "No signal" away. Here requests follow
 * each other within seconds: on a slow line the page would switch with each one.
 * Late is half of NO_ANSWER_MS: the next answer may take twice as long.
 */
export const SLOW_LINE_MS = 60_000;

export function signalInput(queries: readonly AskedQuery[], offline: boolean): SignalInput {
  return {
    offline,
    asking: queries.some((q) => noAnswerYet(q, true)),
    // An error from the server is an answer too.
    ended: queries.map((q) => ({ at: q.isError ? q.errorUpdatedAt : q.dataUpdatedAt, answered: !failedByNetwork(q) })),
  };
}

/** What is known at `nowMs`: something changed, or `waitMs` is over. */
export function signalStep(last: SignalWatch | null, input: SignalInput, nowMs: number): SignalWatch {
  const news = last ? input.ended.filter((e, i) => e.at > 0 && e.at !== last.ended[i]?.at) : [];
  const answered = news.some((e) => e.answered);
  const waited = nowMs - (last?.askedAt ?? nowMs);
  const askedAt = !input.asking ? null : answered ? nowMs : (last?.askedAt ?? nowMs);
  const slowUntil = answered && waited >= NO_ANSWER_MS / 2 ? nowMs + SLOW_LINE_MS : (last?.slowUntil ?? 0);
  const tooLong = askedAt !== null && nowMs >= Math.max(askedAt + NO_ANSWER_MS, slowUntil);
  return {
    ...input,
    askedAt,
    slowUntil,
    lost: input.offline || (!answered && (last?.lost || news.length > 0 || tooLong)),
  };
}

/** When to look again if nothing changes before; null: no need. */
export function waitMs(watch: SignalWatch, nowMs: number): number | null {
  if (watch.lost || watch.askedAt === null) return null;
  return Math.max(watch.askedAt + NO_ANSWER_MS, watch.slowUntil) - nowMs;
}
