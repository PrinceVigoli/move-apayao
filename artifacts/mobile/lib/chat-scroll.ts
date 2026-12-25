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
