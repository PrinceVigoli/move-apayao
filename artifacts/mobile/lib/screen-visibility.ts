/**
 * Whether the app is in front, from a React Native AppState value. Pure so it
 * can be unit tested.
 *
 * Screen polls pass the state from AppState "change" events and treat gaining
 * focus as "in front": they do not trust `AppState.currentState`, which can be
 * stale (even stuck at "background") on an Android start.
 *
 * Only a known "background" or "inactive" counts as hidden: on some Android
 * starts `AppState.currentState` is still null or "unknown" while the app is
 * plainly on screen, and treating that as hidden stopped screen polls (the
 * c-trike count) until the app went to the background and back.
 */
export function isForegroundAppState(state: string | null | undefined): boolean {
  return state !== "background" && state !== "inactive";
}
