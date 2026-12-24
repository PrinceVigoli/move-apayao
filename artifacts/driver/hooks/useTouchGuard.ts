import { useEffect, useRef } from "react";
import { acceptsTouch } from "@/lib/ejeep-home";

/**
 * Wraps the handlers of buttons that can take each other's place. For a moment
 * after `shown` changes they do nothing, so the second half of a double tap
 * never presses the button that came in its place.
 */
export function useTouchGuard(shown: string): (action: () => void) => () => void {
  const shownAt = useRef(0);
  useEffect(() => {
    shownAt.current = performance.now();
  }, [shown]);
  return (action) => () => {
    if (acceptsTouch(shownAt.current, performance.now())) action();
  };
}
