import { Alert, Linking } from "react-native";
import {
  SOS_CALL_911,
  SOS_SIGN_OUT_CONFIRM,
  SOS_SIGN_OUT_OPEN,
  SOS_SIGN_OUT_SENDING,
  SOS_SIGN_OUT_STAY,
  SOS_SIGN_OUT_TITLE,
  sosIsActive,
  sosNotDelivered,
} from "@/lib/sos-core";
import { readSos } from "@/lib/sos-outbox";

/**
 * Before a deliberate sign-out (Task 44 review I4): with an SOS on this
 * phone, ask first. Resolves true to go ahead (no SOS, or "Sign out anyway"),
 * false to stay signed in. An SOS that never reached the office says so,
 * and is kept for the sign-in screen (lib/session.ts clearSession).
 */
export async function confirmSignOutWithSos(): Promise<boolean> {
  const sos = await readSos().catch(() => null);
  if (!sosIsActive(sos)) return true;
  const body = sosNotDelivered(sos) ? SOS_SIGN_OUT_SENDING : SOS_SIGN_OUT_OPEN;
  return new Promise<boolean>((resolve) => {
    Alert.alert(
      SOS_SIGN_OUT_TITLE,
      body,
      [
        {
          text: SOS_CALL_911,
          onPress: () => {
            void Linking.openURL("tel:911").catch(() => undefined);
            resolve(false);
          },
        },
        { text: SOS_SIGN_OUT_STAY, style: "cancel", onPress: () => resolve(false) },
        { text: SOS_SIGN_OUT_CONFIRM, style: "destructive", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}
