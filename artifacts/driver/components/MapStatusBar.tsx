import React, { useCallback, useState } from "react";
import { useFocusEffect } from "expo-router";
import { StatusBar } from "expo-status-bar";

/**
 * Dark clock and battery icons for a screen whose light map runs under the
 * phone's status bar. The app is dark, so they are white everywhere else and
 * could not be read on the map. Only while the screen is in front: the screens
 * opened over it (chat) are dark again.
 */
export function MapStatusBar() {
  const [inFront, setInFront] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setInFront(true);
      return () => setInFront(false);
    }, []),
  );
  return inFront ? <StatusBar style="dark" /> : null;
}
