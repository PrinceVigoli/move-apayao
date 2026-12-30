/**
 * The one home for "how old is too old" thresholds (race review C4, rule 11).
 * Other freshness constants (proximity, share "delayed") move here as their
 * owning tasks touch them.
 *
 * Ordering that must hold (tested): queue join <= dispatch == queue drop.
 * A queued driver whose location is too old to be dispatched is dropped
 * from the queue at the same moment, so a stale driver never holds the head
 * of a line that dispatch would silently skip.
 */

/** A hardware tracker that has not reported for this long is "silent" (Part 8). */
export const TRACKER_SILENT_AFTER_MIN = 30;

/** Dispatch only considers drivers whose phone location is newer than this. */
export const DISPATCH_LOCATION_FRESH_MS = 3 * 60_000;

/** Joining a terminal queue needs a phone location newer than this (Part 11). */
export const QUEUE_JOIN_LOCATION_FRESH_MS = 2 * 60_000;

/**
 * The queue sweeper closes an entry whose driver has no location newer than
 * this. Part 11 said 5 minutes; C4 ties it to the dispatch threshold.
 */
export const QUEUE_STALE_DROP_MS = DISPATCH_LOCATION_FRESH_MS;

/**
 * An e-trike shows as live on its route while its best position is newer than
 * this: the same 3-minute limit as the e-jeep (spec §5.3).
 */
export const ETRIKE_LIVE_FRESH_MS = 3 * 60_000;

/**
 * A point only moves the live position (and only drives the terminal radius
 * rule) when it was captured less than this long ago.
 */
export const LIVE_POSITION_MAX_AGE_MS = 2 * 60_000;

/**
 * A stored fix dated more than this after the server's now is not trusted as
 * fresh (Part 25 navigation origin); within it, it is ordinary clock skew.
 */
export const FUTURE_FIX_SKEW_MS = 30_000;

/**
 * Part 23: a driver's `passenger_no_show` cancel needs a position captured
 * less than this long ago (the same age as a live position).
 */
export const NO_SHOW_LOCATION_FRESH_MS = LIVE_POSITION_MAX_AGE_MS;

/**
 * An active trip, an open walk-up or an e-jeep trip that began longer ago than
 * this counts as not ended: it is listed for the office (D3) and waits on its
 * first page. Nothing closes it automatically (rule 13).
 */
export const STUCK_ACTIVE_WORK_MS = 3 * 60 * 60_000;
