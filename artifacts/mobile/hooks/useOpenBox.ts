import { useCallback, useRef } from "react";
import type {
  LayoutChangeEvent,
  LayoutRectangle,
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView,
} from "react-native";
import type { ConsentChoices, ConsentPart } from "@/components/ConsentBlock";
import { firstOpenBox, offsetToBox } from "@/lib/open-box";

/**
 * "Please tick every box": `show` brings the first box that is not ticked into
 * view, with its text. `scroll` is for the ScrollView, `onPlace` for the
 * ConsentBlock right in it.
 */
export function useOpenBox(choices: ConsentChoices, showAge: boolean) {
  const view = useRef<ScrollView | null>(null);
  const offset = useRef(0);
  const visible = useRef(0);
  const places = useRef<Partial<Record<ConsentPart, LayoutRectangle>>>({});
  /** Where the page was when `show` was called. */
  const asked = useRef<{ offset: number; covered: number } | null>(null);
  // Back from reading the Terms the page starts at its top.
  const ref = useCallback((node: ScrollView | null) => {
    view.current = node;
    offset.current = 0;
    asked.current = null;
  }, []);
  const look = () => {
    const box = firstOpenBox(choices, showAge);
    const row = box && places.current[box];
    if (!asked.current || !row) return;
    const top = (places.current.block?.y ?? 0) + row.y;
    const y = offsetToBox({ ...asked.current, visible: visible.current, top, bottom: top + row.height });
    if (y !== null) view.current?.scrollTo({ y, animated: true });
  };
  return {
    /** `covered`: how much of the page's top lies under the offline bar. */
    show: (covered: number) => {
      asked.current = { offset: offset.current, covered };
      look();
    },
    onPlace: (part: ConsentPart, layout: LayoutRectangle) => {
      places.current[part] = layout;
    },
    scroll: {
      ref,
      scrollEventThrottle: 16,
      onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
        offset.current = e.nativeEvent.contentOffset.y;
      },
      onLayout: (e: LayoutChangeEvent) => {
        visible.current = e.nativeEvent.layout.height;
        // The message under the page may have just taken some of its room.
        look();
        asked.current = null;
      },
    },
  };
}
