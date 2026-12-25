import { useState } from "react";
import { Platform, StatusBar } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { modalInsets, type Insets } from "@/lib/modal-insets";

/** Insets for what is inside a `<Modal>`; see lib/modal-insets.ts. */
export function useModalInsets(): Insets {
  const now = useSafeAreaInsets();
  const [held, setHeld] = useState<Insets>(now);
  const next = modalInsets(held, now, Platform.OS === "android" ? (StatusBar.currentHeight ?? 0) : 0);
  if (next !== held) setHeld(next);
  return next;
}
