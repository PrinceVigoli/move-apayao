/**
 * Whether a click on a link should ask "leave with unsaved changes?" first.
 * Only plain left clicks on links to another page of this dashboard: a link
 * that opens elsewhere (new tab, other site, download) leaves this page
 * intact, or is covered by the browser's own beforeunload prompt. A page also
 * stays open, with everything typed in it, when only the end of its address
 * changes ("/office-phone?show=emergency").
 */
export interface LinkClick {
  href: string
  target?: string | null
  download?: boolean
  button: number
  modifier: boolean
}

export function isInAppPageChange(click: LinkClick, current: string): boolean {
  if (click.button !== 0 || click.modifier || click.download) return false
  if (click.target && click.target !== "_self") return false
  let to: URL
  let from: URL
  try {
    from = new URL(current)
    to = new URL(click.href, from)
  } catch {
    return false
  }
  if (to.origin !== from.origin) return false
  return to.pathname !== from.pathname
}
