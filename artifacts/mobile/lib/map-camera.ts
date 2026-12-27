/**
 * Moves a map's camera and makes sure it gets there.
 *
 * On Android a change of the map's padding stops a move that is under way:
 * react-native-maps then sets the camera to where it is at that moment. And
 * React Native runs a camera command before the padding of the same frame. So
 * a sheet that grew when a destination was chosen left the map on the pickup.
 *
 * And under React Native's new architecture nothing tells the map its size, so
 * the region it should open with is never set: it stays at a guessed zoom, far
 * out, until a move gets there.
 *
 * The move waits until nothing asked for another one for a moment: by then
 * the padding has landed, also while a sheet goes through several sizes.
 * After the move the map is asked whether it is there; if not, it was stopped
 * all the same and moves again. The first place is shown at once: nothing can
 * stop that, and nobody sees the map fly in from far out.
 *
 * Pure (no React Native import) so it runs under node:test;
 * hooks/useMapCamera.ts connects it to a map.
 */

/** Too short to see, long enough for a new padding to land. */
export const CAMERA_SETTLE_MS = 80;
/** After a move should have ended; twice as long after every next try, for a map that starts slowly. */
export const CAMERA_CHECK_MS = 250;
export const CAMERA_TRIES = 4;

interface CameraDeps<T> {
  /** Starts the move, gliding or at once, and says how long it takes. */
  move: (target: T, glide: boolean) => number;
  /** Whether the map shows the target; `ifCovered`: it need not be framed, only not covered. A map that cannot tell is left alone. */
  framed: (target: T, ifCovered: boolean) => Promise<boolean>;
  setTimer: (run: () => void, ms: number) => void;
  clearTimer: () => void;
}

export interface MapCamera<T> {
  /**
   * The last target wins. `ifCovered`: the map is asked first, and moves only when something covers the target;
   * it gets to the place that it is going to before that.
   */
  show: (target: T, ifCovered?: boolean) => void;
  /** The covered place does not matter any more: only the map's own move goes on. */
  forget: () => void;
  /** The person moved the map: it stays where they put it. */
  stop: () => void;
}

export function createMapCamera<T>(deps: CameraDeps<T>): MapCamera<T> {
  let turn = 0;
  let moved = false;
  /** The map showed a place we asked for, or the person took over: from now on it glides. */
  let arrived = false;
  /** It goes to a place it was asked for. */
  let going = false;
  /** What to look at when it is there. */
  let next: { target: T } | null = null;
  const cancel = () => {
    turn += 1;
    going = false;
    next = null;
    deps.clearTimer();
  };
  const camera: MapCamera<T> = {
    show(target, ifCovered = false) {
      if (ifCovered && going) {
        next = { target };
        return;
      }
      cancel();
      going = !ifCovered;
      const mine = turn;
      let tries = 0;
      const move = () => {
        moved = true;
        deps.setTimer(check, deps.move(target, arrived) + CAMERA_CHECK_MS * 2 ** tries);
      };
      const check = () =>
        void deps
          .framed(target, ifCovered)
          .catch(() => true)
          .then((framed) => {
            if (mine !== turn) return;
            if (framed || tries === CAMERA_TRIES) {
              arrived = true;
              going = false;
              if (next) camera.show(next.target, true);
              return;
            }
            tries += 1;
            move();
          });
      deps.setTimer(ifCovered ? check : move, CAMERA_SETTLE_MS);
    },
    forget() {
      if (going) next = null;
      else cancel();
    },
    stop() {
      cancel();
      arrived ||= moved;
    },
  };
  return camera;
}

type ScreenPoint = { x: number; y: number };

/**
 * Whether the two corners the camera was asked to fit lie where they belong:
 * in the middle of what `covered` leaves free of the map, and filling it. Two
 * equal corners are one place: only the middle counts.
 * `corners` as the map draws them now, from its own top left.
 */
export function isFramed(
  [a, b]: readonly [ScreenPoint, ScreenPoint],
  size: { width: number; height: number },
  covered: { top: number; right: number; bottom: number; left: number },
): boolean {
  const width = size.width - covered.left - covered.right;
  const height = size.height - covered.top - covered.bottom;
  const place = a.x === b.x && a.y === b.y;
  const filled = place ? 1 : Math.max(Math.abs(b.x - a.x) / width, Math.abs(b.y - a.y) / height);
  return (
    filled >= 0.7 &&
    filled <= 1.1 &&
    Math.abs((a.x + b.x) / 2 - (covered.left + width / 2)) <= width * 0.1 &&
    Math.abs((a.y + b.y) / 2 - (covered.top + height / 2)) <= height * 0.1
  );
}

/** Half of the pin that is drawn on a chosen place, in dp. */
const PIN_ROOM = 16;

/** Whether a place can be seen with its whole pin: not beside the screen, behind the top bar or behind the sheet. */
export function isUncovered(
  { x, y }: ScreenPoint,
  size: { width: number; height: number },
  covered: { top: number; bottom: number },
): boolean {
  const beside = x < 0 || x > size.width;
  return !beside && y - PIN_ROOM >= covered.top && y + PIN_ROOM <= size.height - covered.bottom;
}
