import { useEffect, useRef, useState } from "react";
import { useIsOffline } from "@/lib/network";
import { signalInput, signalStep, waitMs, type AskedQuery, type SignalWatch } from "@/lib/trike-signal";

/** "No signal" for a page that keeps asking for `queries` (lib/trike-signal.ts). */
export function useNoSignal(...queries: AskedQuery[]): boolean {
  const offline = useIsOffline();
  const input = signalInput(queries, offline);
  const watch = useRef<SignalWatch | null>(null);
  const [lost, setLost] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      const now = Date.now();
      watch.current = signalStep(watch.current, input, now);
      setLost(watch.current.lost);
      const wait = waitMs(watch.current, now);
      if (wait !== null) timer = setTimeout(look, wait);
    };
    look();
    return () => clearTimeout(timer);
    // The input is a new object in every render; its text says whether it changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(input)]);
  return offline || lost;
}
