/** A second tap this soon is the end of a double tap, not a new wish. */
export const DOUBLE_TAP_MS = 600;

/** Says yes to a tap, then no until `DOUBLE_TAP_MS` later. One for each button. */
export function tapGuard(now: () => number = () => performance.now()): () => boolean {
  let last = -Infinity;
  return () => {
    const at = now();
    if (at - last < DOUBLE_TAP_MS) return false;
    last = at;
    return true;
  };
}
