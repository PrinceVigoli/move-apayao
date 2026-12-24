import { Alert, Linking } from "react-native";
import { TERMS_VERSION } from "@/lib/legal-versions";
import { legalContact } from "@/lib/legal-view";

export {
  PRIVACY_VERSION,
  TERMS_VERSION,
  needsAgeConfirmation,
  needsReconsent,
} from "@/lib/legal-versions";
/** Older name for TERMS_VERSION. */
export const LEGAL_VERSION = TERMS_VERSION;
export const LEGAL_BASE_URL = (
  process.env.EXPO_PUBLIC_LEGAL_BASE_URL ||
  "https://moveapayao.com"
).replace(/\/+$/, "");

export function openLegalDocument(document: "terms" | "privacy" | "delete-account") {
  return Linking.openURL(`${LEGAL_BASE_URL}/${document}`);
}

const SUPPORT = legalContact("support");

export function openSupportEmail() {
  return Linking.openURL(`mailto:${SUPPORT.email}?subject=${encodeURIComponent(SUPPORT.subject)}`);
}

/** Opens the email app; a phone without one shows the address instead. */
export function contactSupport() {
  openSupportEmail().catch(() => Alert.alert(`Email us at ${SUPPORT.email}`));
}
