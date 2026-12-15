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

const SUMMARY = [
  "We collect your name, contact details, licence and vehicle details, and your location while you are online.",
  "Passengers see your name, photo, vehicle and live location during their trip. The LGU and DOST project team see trip and location records for operations, safety and reports.",
];

/**
 * Data-use summary plus separate, required consent boxes (Data Privacy Act,
 * RA 10173). Used by sign-up, above the button that creates the account, and
 * by the re-consent screen.
 *
 * Sign-up never shows the age box (drivers hold a licence). The server's
 * POST /auth/consent still requires an age confirmation while the account has
 * none on record, so the re-consent screen shows `showAge` in that case only.
 */
export function ConsentBlock({
  value,
  onChange,
  showAge = false,
  onOpenDocument,
}: {
  value: ConsentChoices;
  onChange: (next: ConsentChoices) => void;
  showAge?: boolean;
  /** Opens a document. Default: the in-app legal screen. The re-consent gate passes its own, because a pushed route would sit under the gate. */
  onOpenDocument?: (doc: LegalDocumentKey) => void;
}) {
  const colors = useColors();
  const router = useRouter();
  const openDocument = (doc: LegalDocumentKey) =>
    onOpenDocument ? onOpenDocument(doc) : router.push({ pathname: "/legal/[doc]", params: { doc } });
  const link = { color: colors.accent, fontFamily: "Inter_600SemiBold" } as const;
  return (
    <View style={styles.wrap}>
      <View style={[styles.summary, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Text style={[styles.summaryTitle, { color: colors.foreground }]}>How we use your data</Text>
        {SUMMARY.map((line) => (
          <View key={line} style={styles.bulletRow}>
            <Text style={[styles.bullet, { color: colors.accent }]}>{"•"}</Text>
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
          label="I am 18 or older."
        >
          I am 18 or older.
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
        hitSlop={10}
        style={[
          styles.box,
          {
            borderColor: checked ? colors.accent : colors.border,
            backgroundColor: checked ? colors.accent : "transparent",
          },
        ]}
      >
        {checked && <Feather name="check" size={13} color="#fff" />}
      </Pressable>
      <Text style={[styles.label, { color: colors.foreground }]} onPress={onToggle}>
        {children}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 12, marginTop: 16 },
  summary: { borderWidth: 1, borderRadius: 14, padding: 14, gap: 6 },
  summaryTitle: { fontSize: 13, fontFamily: "Inter_700Bold", marginBottom: 2 },
  bulletRow: { flexDirection: "row", gap: 8 },
  bullet: { fontSize: 13, lineHeight: 18 },
  summaryText: { flex: 1, fontSize: 12, lineHeight: 18, fontFamily: "Inter_400Regular" },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  box: {
    width: 22,
    height: 22,
    borderRadius: 7,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 1,
  },
  label: { flex: 1, fontSize: 12, lineHeight: 18, fontFamily: "Inter_400Regular" },
});
