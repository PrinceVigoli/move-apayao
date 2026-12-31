/** Reads and presses the windows and boxes of the e-jeep page. Their parts have no hooks, so they can be run right here. */
import { elementsIn, textOf } from "./render"
import assert from "node:assert/strict"
import { isValidElement, type ReactElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"

const { Button } = await import("@/components/ui/button")

type AnyElement = ReactElement<Record<string, unknown>>

/** The same tree with its parts run, so that the buttons inside them can be found. */
function expand(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(expand)
  if (!isValidElement(node)) return node
  const element = node as AnyElement
  if (typeof element.type === "function") return expand((element.type as (props: object) => ReactNode)(element.props))
  return {
    ...element,
    props: { ...element.props, children: expand(element.props.children as ReactNode) },
  } as AnyElement
}

export const partsOf = (node: ReactNode): AnyElement[] => elementsIn(expand(node))

/** The words as they stand there, one entry for each piece of text. */
export const wordsOf = (node: ReactNode): string[] =>
  renderToStaticMarkup(node)
    .replace(/<[^>]+>/g, "|")
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .split("|")
    .filter((words) => words.trim())

export const buttonIn = (node: ReactNode, name: string): AnyElement | undefined =>
  partsOf(node).find((el) => el.type === Button && textOf(el) === name)

/** Off because something is still missing, or because it is being sent. */
export const isOff = (button: AnyElement | undefined): boolean =>
  Boolean(button?.props.disabled || button?.props["aria-disabled"])

export function pressIn(node: ReactNode, name: string): void {
  const button = buttonIn(node, name)
  assert.ok(button, `no button "${name}"`)
  assert.equal(isOff(button), false, `"${name}" is off`)
  ;(button.props.onClick as () => void)()
}
