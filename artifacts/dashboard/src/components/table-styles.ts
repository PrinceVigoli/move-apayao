/**
 * A sticky first column on a table that scrolls sideways. The cell needs an
 * opaque background so rows scrolling under it stay hidden; on row hover it
 * lays the row's own hover tint (muted at 50%) over that card colour, so the
 * whole row changes colour as one. The row must carry the `group` class.
 */
export const STICKY_FIRST_CELL =
  "sticky left-0 z-10 bg-card transition-colors group-hover:[background-image:linear-gradient(hsl(var(--muted)/0.5),hsl(var(--muted)/0.5))]"
