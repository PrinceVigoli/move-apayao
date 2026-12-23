/**
 * Links between the service cards and the "How it works" tabs.
 *
 * A card link carries "#how-ejeep" / "#how-etrike" / "#how-ctrike" so it still
 * works as a deep link, but a click is handled directly through a window
 * event: clicking the same link twice does not change the hash, so
 * "hashchange" alone would not fire the second time.
 */

/** Window event a card link sends; `detail` is the service id. */
export const SHOW_SERVICE_EVENT = "moveapayao:show-service";

/**
 * Old hash ids that still open a tab. "#how-trike" was the on-demand trike
 * tab, which is now the C-trike tab.
 */
export const SERVICE_HASH_ALIASES: Readonly<Record<string, string>> = {
  trike: "ctrike",
};

/** The hash for a service's "How it works" tab. */
export function serviceHash(id: string): string {
  return `#how-${id}`;
}

/**
 * "#how-<id>" (or an aliased old id) selects a tab; anything else returns
 * null.
 */
export function serviceFromHash<T extends string>(
  hash: string,
  ids: readonly T[],
  aliases: Readonly<Record<string, string>> = SERVICE_HASH_ALIASES,
): T | null {
  if (!hash.startsWith("#how-")) return null;
  const raw = hash.slice("#how-".length);
  const id = Object.hasOwn(aliases, raw) ? aliases[raw]! : raw;
  return (ids as readonly string[]).includes(id) ? (id as T) : null;
}

/**
 * The element id a hash points at, for hashes that are not service tabs
 * (such as "#download", which the driver apps' wrong-app screen opens).
 * The page renders client-side, so on a fresh load the browser finds no
 * element to jump to and the page has to scroll there itself. Returns null
 * for "#how-…" hashes (the service tabs, handled by serviceFromHash) and
 * for empty or malformed hashes.
 */
export function pageAnchorFromHash(hash: string): string | null {
  if (!hash.startsWith("#") || hash.length < 2) return null;
  if (hash.startsWith("#how-")) return null;
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return null;
  }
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
