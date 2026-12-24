import { Alert } from "react-native";

/** Asks before signing out: without signal there is no way back in. */
export function confirmSignOut(signOut: () => Promise<void>): void {
  Alert.alert("Sign out?", "You need signal to sign in again.", [
    { text: "Stay", style: "cancel" },
    { text: "Sign out", style: "destructive", onPress: () => void signOut() },
  ]);
}
