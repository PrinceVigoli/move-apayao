/**
 * The opening screen stands in index.html, beside the place of the program: so it is there before the program, also
 * when that never comes, and its movement does not begin again when the program takes over.
 */
let screen: HTMLElement | null = null
/** So many parts of the page wait for the whole page at the moment. */
let waiting = 0

/** Shows the opening screen while somebody waits. Without them the page is there, or says itself what went wrong. */
export function updateOpeningScreen(): void {
  screen ??= document.getElementById("opening")
  if (!screen) return
  // Taken out, not only hidden: a movement that nobody sees would go on all day.
  if (waiting === 0) screen.remove()
  else if (!screen.isConnected) document.body.prepend(screen)
}

/** Keeps the opening screen until the function that comes back is called. */
export function keepOpeningScreen(): () => void {
  waiting++
  updateOpeningScreen()
  return () => {
    waiting--
    // A moment later: another part of the page can begin to wait in the same step.
    queueMicrotask(updateOpeningScreen)
  }
}
