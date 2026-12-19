/**
 * Links between the service cards and the "How it works" tabs.
 *
 * A card link carries "#how-ejeep" / "#how-trike" so it still works as a deep
 * link, but a click is handled directly through a window event: clicking the
 * same link twice does not change the hash, so "hashchange" alone would not
 * fire the second time.
 */

/** Window event a card link sends; `detail` is the service id. */
export const SHOW_SERVICE_EVENT = "moveapayao:show-service";

/** The hash for a service's "How it works" tab. */
export function serviceHash(id: string): string {
  return `#how-${id}`;
}

/** "#how-ejeep" / "#how-trike" select a tab; anything else returns null. */
export function serviceFromHash<T extends string>(
  hash: string,
  ids: readonly T[],
): T | null {
  if (!hash.startsWith("#how-")) return null;
  const id = hash.slice("#how-".length);
  return (ids as readonly string[]).includes(id) ? (id as T) : null;
}

/**
 * True when a click should be left to the browser (new tab, new window,
 * download, or not the main button).
 */
export function isModifiedClick(event: {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): boolean {
  return (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  );
}
