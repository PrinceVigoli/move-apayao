import { useCallback, useState } from "react";
import { useFocusEffect } from "expo-router";

/**
 * True while this page is the one in front, false under another page (the
 * chat, a new ride request). Unlike useScreenVisible it stays true while the
 * app is in the background: a sheet is still there after a call.
 */
export function usePageInFront(): boolean {
  const [inFront, setInFront] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setInFront(true);
      return () => setInFront(false);
    }, []),
  );
  return inFront;
}
