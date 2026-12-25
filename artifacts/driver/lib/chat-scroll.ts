/**
 * Whether the chat is (still) at its end, so that it follows what gets longer
 * there: a new message, or a photo that goes from "Sending…" to sent.
 *
 * Only scrolling up leaves the end. The distance to the end alone says
 * nothing: it also grows when the list itself gets longer, and the list is
 * away from the end while it scrolls there.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
const NEAR_END = 80;

export function staysAtEnd(
  was: boolean,
  lastOffset: number,
  now: { offset: number; content: number; visible: number },
): boolean {
  if (now.content - (now.offset + now.visible) < NEAR_END) return true;
  return was && now.offset >= lastOffset;
}

/**
 * Keeps the chat at its end when the list itself gets another height: the
 * keyboard, a notice or a second typed line takes room from it, and Android
 * leaves the list where it was, so the newest messages go out of sight. Who
 * reads older messages is not moved.
 *
 * Android runs a scroll before the new height of the same frame. So the list
 * goes to its end at once, to keep up with the keyboard, and again two frames
 * later, when the new height is there for sure.
 */
export function followNewHeight(
  atEnd: () => boolean,
  toEnd: () => void,
  nextFrame: (run: () => void) => unknown,
): void {
  const go = () => {
    if (atEnd()) toEnd();
  };
  go();
  nextFrame(() => nextFrame(go));
}
