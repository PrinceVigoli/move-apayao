import { Linking } from "react-native";
import { TERMS_VERSION } from "@/lib/legal-versions";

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

export function openSupportEmail() {
  const email = process.env.EXPO_PUBLIC_SUPPORT_EMAIL || "support@moveapayao.com";
  return Linking.openURL(
    `mailto:${email}?subject=${encodeURIComponent("MOVE Apayao driver support")}`,
  );
}
