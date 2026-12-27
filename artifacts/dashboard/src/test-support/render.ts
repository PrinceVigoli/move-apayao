/**
 * Lets node:test render dashboard components without a browser or Vite. Import
 * it first, then load the component with `await import(...)`.
 *
 * It gives each dashboard module an empty `import.meta.env` (so there is no
 * Google Maps key) and the global `React` that tsx's JSX output expects.
 */
import { registerHooks } from "node:module"
import * as React from "react"

registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context)
    if (!url.includes("/dashboard/src/") || !result.source) return result
    return { ...result, source: `import.meta.env ??= {};${result.source.toString()}` }
  },
})
;(globalThis as { React?: typeof React }).React = React

type AnyElement = React.ReactElement<Record<string, unknown>>

/** Every element in a tree a hook-free component returned (children are not rendered further). */
export function elementsIn(node: React.ReactNode): AnyElement[] {
  if (Array.isArray(node)) return node.flatMap(elementsIn)
  if (!React.isValidElement(node)) return []
  const element = node as AnyElement
  return [element, ...elementsIn(element.props.children as React.ReactNode)]
}

/** The plain text inside a node. */
export function textOf(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(textOf).join("")
  return React.isValidElement(node) ? textOf((node as AnyElement).props.children as React.ReactNode) : ""
}
