const LOCK_NAME = "move-apayao:sos-alarm"

/** The part of `navigator.locks` that is used here. */
export interface TabLocks {
  request(name: string, options: { mode: "shared" }, whileHeld: () => Promise<void>): Promise<unknown>
}

/**
 * Browsers put a tab to sleep that nobody has looked at for some minutes, and a
 * sleeping tab neither asks for SOS nor rings. They leave a tab alone that
 * holds a Web Lock. Returns the function that lets go. It is a help, not a
 * condition: where there are no locks, the page works as without this.
 */
export function keepTabAwake(locks: TabLocks | null = navigator.locks ?? null): () => void {
  let letGo = () => {}
  const untilLetGo = new Promise<void>((resolve) => {
    letGo = resolve
  })
  try {
    locks?.request(LOCK_NAME, { mode: "shared" }, () => untilLetGo).catch(() => {})
  } catch {
    // Some browsers refuse at once, for example on a page without storage.
  }
  return letGo
}
