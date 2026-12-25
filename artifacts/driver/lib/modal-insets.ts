/**
 * The room a Modal keeps free for the status bar and the navigation bar.
 *
 * On Android a Modal is a window of its own that also draws behind the bars
 * (edge to edge), but the insets come from the app's window below it, and
 * those can fall to 0 while the Modal is open: its title was then under the
 * clock. The app is portrait only, so the largest ones seen are the true ones.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export function modalInsets(held: Insets, now: Insets, statusBarHeight: number): Insets {
  const next = {
    top: Math.max(held.top, now.top, statusBarHeight),
    right: Math.max(held.right, now.right),
    bottom: Math.max(held.bottom, now.bottom),
    left: Math.max(held.left, now.left),
  };
  const same =
    next.top === held.top && next.right === held.right && next.bottom === held.bottom && next.left === held.left;
  return same ? held : next;
}
