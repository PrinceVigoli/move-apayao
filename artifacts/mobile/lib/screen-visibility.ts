/**
 * Whether the app is in front, from React Native's AppState value. Pure (the
 * caller passes `AppState.currentState`) so it can be unit tested.
 *
 * Only a known "background" or "inactive" counts as hidden: on some Android
 * starts `AppState.currentState` is still null or "unknown" while the app is
 * plainly on screen, and treating that as hidden stopped screen polls (the
 * c-trike count) until the app went to the background and back.
 */
export function isForegroundAppState(state: string | null | undefined): boolean {
  return state !== "background" && state !== "inactive";
}
