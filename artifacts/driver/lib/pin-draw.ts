/** Long enough for Android to lay a pin out; after this its picture is kept. */
export const PIN_DRAW_MS = 500;

/**
 * A picture can get lost while the map still moves. By now it stands still,
 * and the pin is drawn once more for a moment.
 */
export const PIN_AGAIN_MS = 1500;
export const PIN_AGAIN_FOR_MS = 100;

/** For a pin that is drawn since its look changed: says when that goes off, on and off. Returns how to stop it. */
export function drawPin(onChange: (draws: boolean) => void): () => void {
  const timers = [
    setTimeout(() => onChange(false), PIN_DRAW_MS),
    setTimeout(() => onChange(true), PIN_AGAIN_MS),
    setTimeout(() => onChange(false), PIN_AGAIN_MS + PIN_AGAIN_FOR_MS),
  ];
  return () => timers.forEach((timer) => clearTimeout(timer));
}
