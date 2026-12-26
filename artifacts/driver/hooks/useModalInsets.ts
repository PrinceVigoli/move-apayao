import { createContext, useContext, useState } from "react";
import { Platform, StatusBar } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { modalInsets, type Insets } from "@/lib/modal-insets";

/**
 * The phone's own insets. Those of the screens also have the app's bars at the
 * top in them (app/_layout.tsx), and a `<Modal>` is a window over those bars.
 */
export const PhoneInsets = createContext<Insets | null>(null);

/** Insets for what is inside a `<Modal>`; see lib/modal-insets.ts. */
export function useModalInsets(): Insets {
  const here = useSafeAreaInsets();
  const now = useContext(PhoneInsets) ?? here;
  const [held, setHeld] = useState<Insets>(now);
  const next = modalInsets(held, now, Platform.OS === "android" ? (StatusBar.currentHeight ?? 0) : 0);
  if (next !== held) setHeld(next);
  return next;
}
