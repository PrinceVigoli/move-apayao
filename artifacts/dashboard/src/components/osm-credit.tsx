/** Our place names come from OpenStreetMap, whose licence asks for this line wherever one is shown. */
export function OsmCredit() {
  return (
    <a
      href="https://www.openstreetmap.org/copyright"
      target="_blank"
      rel="noreferrer"
      className="text-xs text-muted-foreground underline-offset-4 hover:underline"
    >
      © OpenStreetMap
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  )
}
