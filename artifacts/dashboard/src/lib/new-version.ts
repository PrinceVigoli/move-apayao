/**
 * An update changes the page on the server, not the pages that are open: those go on with the old version until
 * somebody loads them again. And a browser that is started again shows its tabs out of its own store, without asking
 * the server. So the page asks for the newest version by itself; hooks/use-new-version.ts knows when.
 */
import { limited } from "@workspace/api-client-react"

const ANSWER_LIMIT_MS = 10_000
/** So long a weak line gets for the files of a new version. */
const FILES_LIMIT_MS = 60_000
/** So long the same version is not loaded again: something on the way to the server could go on giving the old page. */
const AGAIN_MS = 10 * 60_000
const LOADED_KEY = "moveapayao.admin.loaded-version"

/**
 * The version of a first page: the addresses of its program and of its colours. Their names change with what is in
 * them. Null: no page of ours.
 */
export function versionIn(html: string): string | null {
  const first = (ending: string) => new RegExp(`"([^"]*/assets/[\\w.-]+\\.${ending})"`).exec(html)?.[1]
  const program = first("js")
  return program ? [program, first("css")].filter(Boolean).join(" ") : null
}

/** The version that the server has now. Null when no good answer comes. */
export async function askNewestVersion(): Promise<string | null> {
  const html = await limited(async (signal) => {
    const page = await fetch(import.meta.env.BASE_URL || "/", { cache: "no-store", signal })
    return page.ok ? page.text() : ""
  }, ANSWER_LIMIT_MS).catch(() => "")
  return versionIn(html)
}

/**
 * Fetches the files of a version into the browser's own store. A page that begins anew without them stays white: it
 * shows nothing, and no SOS rings. With them it is there again at once.
 */
export function filesArrive(version: string): Promise<boolean> {
  return limited(async (signal) => {
    for (const file of version.split(" ")) {
      const answer = await fetch(file, { signal })
      if (!answer.ok) return false
      // To its end: a line can break in the middle of a file.
      await answer.blob()
    }
    return true
  }, FILES_LIMIT_MS).catch(() => false)
}

/** Loads the page again to get `version`, unless that was done a moment ago. */
export function loadVersion(version: string): void {
  try {
    const [last, at] = (window.sessionStorage.getItem(LOADED_KEY) ?? "").split("|")
    if (last === version && Math.abs(Date.now() - Number(at)) < AGAIN_MS) return
    window.sessionStorage.setItem(LOADED_KEY, `${version}|${Date.now()}`)
  } catch {
    // Without a memory nothing would stop a page that loads itself over and over.
    return
  }
  window.location.reload()
}
