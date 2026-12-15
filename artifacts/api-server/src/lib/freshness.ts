/**
 * The one home for "how old is too old" thresholds (race review C4, rule 11).
 * Other freshness constants (dispatch, queue join, queue drop, live position)
 * move here as their owning tasks touch them.
 */

/** A hardware tracker that has not reported for this long is "silent" (Part 8). */
export const TRACKER_SILENT_AFTER_MIN = 30;
