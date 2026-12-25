import { useCallback, useRef, useState } from "react";
import {
  AccessibilityInfo,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollView,
} from "react-native";
import { STAR_NEEDED, offsetToShow } from "@/lib/star-rating";

/**
 * "Submit rating" without a star: `ask` says so under the stars and aloud, and
 * brings them into view. `scroll` is for the ScrollView, `stars` for the
 * StarRating right in it.
 */
export function useStarNeeded() {
  const [missing, setMissing] = useState(false);
  const view = useRef<ScrollView | null>(null);
  const place = useRef({ offset: 0, visible: 0, top: 0, bottom: 0 });
  // A sheet that opens again starts at its top.
  const ref = useCallback((node: ScrollView | null) => {
    view.current = node;
    place.current.offset = 0;
  }, []);
  return {
    ask: () => {
      setMissing(true);
      // Not left to a live region: the stars can be out of view, and a second tap changes no words.
      AccessibilityInfo.announceForAccessibility(STAR_NEEDED);
      const y = offsetToShow(place.current);
      if (y !== null) view.current?.scrollTo({ y, animated: true });
    },
    clear: () => setMissing(false),
    scroll: {
      ref,
      scrollEventThrottle: 16,
      onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
        place.current.offset = e.nativeEvent.contentOffset.y;
      },
      onLayout: (e: LayoutChangeEvent) => {
        place.current.visible = e.nativeEvent.layout.height;
      },
    },
    stars: {
      missing,
      onLayout: (e: LayoutChangeEvent) => {
        const { y, height } = e.nativeEvent.layout;
        place.current.top = y;
        place.current.bottom = y + height;
      },
    },
  };
}
