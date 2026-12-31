import type { ReactNode } from "react"

/**
 * A place for a text that changes, always as large as the longest of `texts`.
 * The first click anywhere on a page starts the sound of an SOS, so what is
 * said about it changes while the mouse button is still down. If that moved
 * the page, the click would land beside what was pressed.
 */
export function SteadyText({ texts, status, children }: { texts: string[]; status?: boolean; children: ReactNode }) {
  return (
    <span className="grid min-w-0 items-center">
      {texts.map((text) => (
        <span key={text} aria-hidden="true" className="invisible [grid-area:1/1]">
          {text}
        </span>
      ))}
      <span role={status ? "status" : undefined} className="[grid-area:1/1]">
        {children}
      </span>
    </span>
  )
}
