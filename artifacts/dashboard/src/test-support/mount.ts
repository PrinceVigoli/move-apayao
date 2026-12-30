/**
 * Runs hooks, providers and components with their effects, timers and browser
 * events, but without a browser. Import this right after render.ts, which is
 * for markup.
 */
import { registerHooks } from "node:module"
import { act, createElement, type ReactNode } from "react"

export const page = Object.assign(new EventTarget(), {
  visibilityState: "visible" as DocumentVisibilityState,
  activeElement: null,
  body: null,
})
export const tab = Object.assign(new EventTarget(), {
  document: page,
  HTMLIFrameElement: class {},
  // Looked up at every call: a test may have put its own clock in their place.
  setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms),
  clearTimeout: (timer?: ReturnType<typeof setTimeout>) => clearTimeout(timer),
  setInterval: (run: () => void, ms?: number) => setInterval(run, ms),
  clearInterval: (timer?: ReturnType<typeof setInterval>) => clearInterval(timer),
})
Object.assign(page, { defaultView: tab })
Object.assign(globalThis, { window: tab, document: page, HTMLElement: class {}, IS_REACT_ACT_ENVIRONMENT: true })

/** Shows components without elements of their own; the answer takes them away again. */
export async function mount(node: ReactNode): Promise<() => Promise<void>> {
  const { createRoot } = await import("react-dom/client")
  const root = { nodeType: 1, nodeName: "DIV", tagName: "DIV", ownerDocument: page, addEventListener() {} }
  const view = createRoot(root as unknown as Element)
  await act(async () => view.render(node))
  return () => act(async () => view.unmount())
}

/**
 * Runs one component with its hooks. `tree()` is what it shows at the moment,
 * to read and to press; its elements are only described, so refs stay empty.
 */
export async function run(component: () => ReactNode, around: (node: ReactNode) => ReactNode = (node) => node) {
  let tree: ReactNode
  const end = await mount(
    around(
      createElement(function Run() {
        tree = component()
        return null
      }),
    ),
  )
  return { tree: () => tree, end }
}

/** A press with the mouse or a finger on a box that is guarded against double clicks. Was it held back? */
export function pressOn(box: { props: object }, clientX: number, clientY: number, timeStamp = performance.now()): boolean {
  const { onPointerDownCapture, onClickCapture } = box.props as Record<string, (event: object) => void>
  let isHeld = false
  const stop = { preventDefault: () => void (isHeld = true), stopPropagation() {} }
  onPointerDownCapture!({ timeStamp, clientX, clientY, ...stop })
  onClickCapture!({ timeStamp, detail: 1, currentTarget: { dataset: {} }, ...stop })
  return isHeld
}

/** A click in a window that is open or that fades out ("closed"), long after it came up. Was it held back? `detail` 0: with the keyboard. */
export function clickIsHeld(box: { props: object }, state: string, detail: number): boolean {
  let isHeld = false
  ;(box.props as { onClickCapture: (event: object) => void }).onClickCapture({
    timeStamp: performance.now() + 5000,
    detail,
    currentTarget: { dataset: { state } },
    preventDefault: () => void (isHeld = true),
    stopPropagation() {},
  })
  return isHeld
}

// Modules keep things in their memory. `import("./x.ts?tab=2")` loads a new
// copy of x and of every admin page module below it, like a new browser tab.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const found = nextResolve(specifier, context)
    const number = /\?tab=\d+$/.exec(context.parentURL ?? "")?.[0]
    return number && found.url.includes("/dashboard/src/") ? { ...found, url: found.url + number } : found
  },
})
