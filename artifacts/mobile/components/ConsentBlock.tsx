import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { useRouter } from "expo-router";
import type { LegalDocumentKey } from "@workspace/legal-content";

export interface ConsentChoices {
  terms: boolean;
  privacy: boolean;
  age: boolean;
}

export const NO_CONSENT: ConsentChoices = { terms: false, privacy: false, age: false };

/** Every shown box is ticked. The age box counts only when it is shown. */
export function consentComplete(choices: ConsentChoices, showAge: boolean): boolean {
  return choices.terms && choices.privacy && (!showAge || choices.age);
}

export const CONSENT_INCOMPLETE_MESSAGE = "Please tick every box to continue.";

/** The error to show after a tick: the one about the boxes goes when all are ticked. */
export function errorAfterTicks(error: string | null, choices: ConsentChoices, showAge: boolean): string | null {
  return error === CONSENT_INCOMPLETE_MESSAGE && consentComplete(choices, showAge) ? null : error;
}

const SUMMARY = [
  "We collect your name, contact details, profile photo, bookings, chat messages and photos, and your location while you book or ride.",
  "The driver of your e-jeep or c-trike sees your name and where you get on and off. A c-trike driver also gets your photo, phone number and chat. An e-jeep driver sees your photo and live location only while you share your location. E-trike drivers see where people wait, not who.",
  "The LGU and DOST project team see trip records for operations and safety. Provincial administrators and superadmins can read chats for safety, support and disputes.",
  "You can ask us to delete your data. Open Profile, then Privacy & security.",
];

/**
 * Data-use summary plus separate, required consent boxes (Data Privacy Act,
 * RA 10173). Used by sign-up, above the Create account button, and by the
 * re-consent screen.
 */
export function ConsentBlock({
  value,
  onChange,
  showAge,
  onOpenDocument,
}: {
  value: ConsentChoices;
  onChange: (next: ConsentChoices) => void;
  showAge: boolean;
  /** Opens a document. Default: the in-app legal screen. The re-consent gate passes its own, because a pushed route would sit under the gate. */
  onOpenDocument?: (doc: LegalDocumentKey) => void;
}) {
  const colors = useColors();
  const router = useRouter();
  const openDocument = (doc: LegalDocumentKey) =>
    onOpenDocument ? onOpenDocument(doc) : router.push({ pathname: "/legal/[doc]", params: { doc } });
  const link = { color: colors.primaryStrong, fontFamily: "Inter_600SemiBold" } as const;
  return (
    <View style={styles.wrap}>
      <View style={[styles.summary, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Text style={[styles.summaryTitle, { color: colors.foreground }]}>How we use your data</Text>
        {SUMMARY.map((line) => (
          <View key={line} style={styles.bulletRow}>
            <Text style={[styles.bullet, { color: colors.primary }]}>{"•"}</Text>
            <Text style={[styles.summaryText, { color: colors.mutedForeground }]}>{line}</Text>
          </View>
        ))}
      </View>
      <ConsentCheck
        checked={value.terms}
        onToggle={() => onChange({ ...value, terms: !value.terms })}
        label="I agree to the Terms of Service"
      >
        I agree to the{" "}
        <Text style={link} onPress={() => openDocument("terms")}>
          Terms of Service
        </Text>
      </ConsentCheck>
      <ConsentCheck
        checked={value.privacy}
        onToggle={() => onChange({ ...value, privacy: !value.privacy })}
        label="I have read the Privacy Notice and I consent to MOVE Apayao processing my personal data"
      >
        I have read the{" "}
        <Text style={link} onPress={() => openDocument("privacy")}>
          Privacy Notice
        </Text>{" "}
        and I consent to MOVE Apayao processing my personal data, including my location during
        bookings and trips, to provide rides, safety and service reports.
      </ConsentCheck>
      {showAge && (
        <ConsentCheck
          checked={value.age}
          onToggle={() => onChange({ ...value, age: !value.age })}
          label="I am 18 or older, or I have my parent's or guardian's permission to use this app."
        >
          I am 18 or older, or I have my parent&apos;s or guardian&apos;s permission to use this app.
        </ConsentCheck>
      )}
    </View>
  );
}

function ConsentCheck({
  checked,
  onToggle,
  label,
  children,
}: {
  checked: boolean;
  onToggle: () => void;
  label: string;
  children: React.ReactNode;
}) {
  const colors = useColors();
  return (
    <View style={styles.row}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="checkbox"
        accessibilityLabel={label}
        accessibilityState={{ checked }}
        hitSlop={12}
        style={[
          styles.box,
          {
            borderColor: checked ? colors.primary : colors.borderStrong,
            backgroundColor: checked ? colors.primary : colors.card,
          },
        ]}
      >
        {checked && <Feather name="check" size={16} color={colors.primaryForeground} />}
      </Pressable>
      <Text style={[styles.label, { color: colors.foreground }]} onPress={onToggle}>
        {children}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 16, marginTop: 16 },
  summary: { borderWidth: 1, borderRadius: 14, padding: 16, gap: 8 },
  summaryTitle: { fontSize: 15, lineHeight: 22, fontFamily: "Inter_700Bold", marginBottom: 2 },
  bulletRow: { flexDirection: "row", gap: 8 },
  bullet: { fontSize: 14, lineHeight: 20 },
  summaryText: { flex: 1, fontSize: 14, lineHeight: 20, fontFamily: "Inter_400Regular" },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  box: {
    width: 24,
    height: 24,
    borderRadius: 7,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 0,
  },
  label: { flex: 1, fontSize: 14, lineHeight: 22, fontFamily: "Inter_400Regular" },
});
