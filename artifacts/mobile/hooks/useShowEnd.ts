import { useRef } from "react";
import type { ScrollView } from "react-native";

/** Props for a ScrollView: when `open` turns true, the field that appears at its end moves into view. */
export function useShowEnd(open: boolean) {
  const ref = useRef<ScrollView>(null);
  const was = useRef(false);
  // Only once it has its place: before that the end is still the old one.
  const onContentSizeChange = () => {
    if (open && !was.current) ref.current?.scrollToEnd({ animated: true });
    was.current = open;
  };
  return { ref, onContentSizeChange };
}
