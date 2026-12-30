import { useLocation, useSearch } from "wouter"

/** What a page lets the office choose. The first word of each list is what the page shows normally. */
type Choices = Readonly<Record<string, readonly [string, ...string[]]>>
type Chosen<D extends Choices> = { [K in keyof D]: D[K][number] }

export function choicesIn<const D extends Choices>(search: string, choices: D): Chosen<D> {
  const address = new URLSearchParams(search)
  return Object.fromEntries(
    Object.entries(choices).map(([name, words]) => [name, words.find((word) => word === address.get(name)) ?? words[0]]),
  ) as Chosen<D>
}

/** The end of the address after a choice, with its "?"; "" when the page shows what it shows normally. */
export function searchWith<const D extends Choices>(search: string, choices: D, next: Partial<Chosen<D>>): string {
  const address = new URLSearchParams(search)
  for (const [name, word] of Object.entries(next) as [string, string | undefined][]) {
    if (word === undefined || word === choices[name]?.[0]) address.delete(name)
    else address.set(name, word)
  }
  const rest = address.toString()
  return rest ? `?${rest}` : ""
}

/**
 * What a page shows stands in its address, for example "/incidents?status=open".
 * So a line on the first page can open exactly what it counts, a page that is
 * loaded again shows the same, and its entry in the menu brings back
 * everything. Choices made together go into one call.
 */
export function useAddressChoices<const D extends Choices>(choices: D): [Chosen<D>, (next: Partial<Chosen<D>>) => void] {
  const search = useSearch()
  const [path, navigate] = useLocation()
  return [
    choicesIn(search, choices),
    (next) => navigate(`${path}${searchWith(search, choices, next)}`, { replace: true }),
  ]
}
