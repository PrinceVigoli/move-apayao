/**
 * How long a pin is drawn. Android copies a pin's view into a picture, again
 * and again while that is on: after a new look it goes off as soon as it can.
 */

export const PIN_DRAW_MS = 500;
/**
 * A pin that was off the screen while the map moved could stay away after a
 * new look. By now the map stands still: it is drawn once more, for a moment.
 */
export const PIN_AGAIN_MS = 1500;
export const PIN_AGAIN_FOR_MS = 100;

/** After a new look, which is drawn already: tells when drawing goes off and on. Returns how to stop. */
export function drawPin(onChange: (draws: boolean) => void): () => void {
  const timers = [
    setTimeout(() => onChange(false), PIN_DRAW_MS),
    setTimeout(() => onChange(true), PIN_AGAIN_MS),
    setTimeout(() => onChange(false), PIN_AGAIN_MS + PIN_AGAIN_FOR_MS),
  ];
  return () => timers.forEach((timer) => clearTimeout(timer));
}
