import { Alert } from "react-native";
import { flushRunTaps, unsentRunTaps } from "@/lib/run-taps";

/**
 * Before a deliberate sign-out: sends the e-jeep taps that still wait, for up
 * to 12 seconds, and asks when some are left. Signing out deletes them. True:
 * go ahead.
 */
export async function confirmSignOutWithTaps(): Promise<boolean> {
  if (await flushRunTaps()) return true;
  const left = unsentRunTaps();
  if (left === 0) return true;
  return new Promise<boolean>((resolve) => {
    Alert.alert(
      left === 1 ? "1 tap is not saved yet." : `${left} taps are not saved yet.`,
      "Sign out anyway?",
      [
        { text: "Stay signed in", style: "cancel", onPress: () => resolve(false) },
        { text: "Sign out anyway", style: "destructive", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}
