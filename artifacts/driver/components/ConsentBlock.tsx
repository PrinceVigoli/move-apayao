import React from "react";
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent, type LayoutRectangle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { APP_VARIANT } from "@/lib/app-variant";
import { font, minTarget, radius, space, typography } from "@/constants/theme";
import { useRouter } from "expo-router";
import type { LegalDocumentKey } from "@workspace/legal-content";

export interface ConsentChoices {
  terms: boolean;
  privacy: boolean;
  age: boolean;
}

/** The whole block, or one box with its text. */
export type ConsentPart = "block" | keyof ConsentChoices;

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

// The passenger map shows a c-trike driver by name and photo, an LGU driver only by vehicle.
const SUMMARY =
  APP_VARIANT === "trike"
    ? [
        "We collect your name, contact details, licence and vehicle details, your location while you are online, during trips and during an SOS, and your chat messages and photos.",
        "While you are online, passengers see your first name, photo, rating, vehicle, plate and live location. During a ride your passenger also sees your full name, phone number and number of trips. After the ride they no longer see your phone number. They see your location again only when you are online and free, like every passenger.",
        "Your passenger can send a link to family or friends. Anyone with the link sees your first name and last initial, your plate and, until the ride ends, your live location.",
        "The LGU and DOST project team see trip and location records for operations, safety and reports. Provincial administrators and superadmins can read chats for safety, support and disputes.",
      ]
    : [
        "We collect your name, contact details, licence and vehicle details, and your location while you are online, during trips and during an SOS.",
        "While you are online, passengers see your vehicle and its live location. For an e-trike they also see the plate and the route. E-jeep receipts show your first name and last initial.",
        "The LGU and DOST project team see trip and location records for operations, safety and reports.",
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
  onPlace,
}: {
  value: ConsentChoices;
  onChange: (next: ConsentChoices) => void;
  showAge?: boolean;
  /** Opens a document. Default: the in-app legal screen. The re-consent gate passes its own, because a pushed route would sit under the gate. */
  onOpenDocument?: (doc: LegalDocumentKey) => void;
  /** Where each part stands: the block in what holds it, a box in the block. */
  onPlace?: (part: ConsentPart, layout: LayoutRectangle) => void;
}) {
  const colors = useColors();
  const router = useRouter();
  const openDocument = (doc: LegalDocumentKey) =>
    onOpenDocument ? onOpenDocument(doc) : router.push({ pathname: "/legal/[doc]", params: { doc } });
  const link = { color: colors.accent, fontFamily: font.semibold } as const;
  const place = (part: ConsentPart) =>
    onPlace && ((e: LayoutChangeEvent) => onPlace(part, e.nativeEvent.layout));
  return (
    <View style={styles.wrap} onLayout={place("block")}>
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
        onLayout={place("terms")}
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
        onLayout={place("privacy")}
        onToggle={() => onChange({ ...value, privacy: !value.privacy })}
        label="I have read the Privacy Notice and I consent to MOVE Apayao processing my personal data"
      >
        I have read the{" "}
        <Text style={link} onPress={() => openDocument("privacy")}>
          Privacy Notice
        </Text>{" "}
        and I consent to MOVE Apayao processing my personal data, including my location while
        I am online, during trips and during an SOS, to provide rides, safety and service reports.
      </ConsentCheck>
      {showAge && (
        <ConsentCheck
          checked={value.age}
          onLayout={place("age")}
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
  onLayout,
  onToggle,
  label,
  children,
}: {
  checked: boolean;
  onLayout?: (e: LayoutChangeEvent) => void;
  onToggle: () => void;
  label: string;
  children: React.ReactNode;
}) {
  const colors = useColors();
  return (
    <View style={styles.row} onLayout={onLayout}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="checkbox"
        accessibilityLabel={label}
        accessibilityState={{ checked }}
        style={styles.target}
      >
        <View
          style={[
            styles.box,
            {
              borderColor: checked ? colors.accent : colors.borderStrong,
              backgroundColor: checked ? colors.accent : "transparent",
            },
          ]}
        >
          {checked && <Feather name="check" size={16} color={colors.accentForeground} />}
        </View>
      </Pressable>
      <Text style={[styles.label, { color: colors.foreground }]} onPress={onToggle}>
        {children}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.md, marginTop: space.lg },
  summary: { borderWidth: 1, borderRadius: radius.md, padding: 14, gap: 6 },
  summaryTitle: { ...typography.label, fontFamily: font.bold, marginBottom: 2 },
  bulletRow: { flexDirection: "row", gap: space.sm },
  bullet: { ...typography.bodySm },
  summaryText: { ...typography.bodySm, flex: 1 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: space.xs },
  // 48 dp touch target around a 24 dp box; the negative margin keeps the
  // box aligned with the summary card edge.
  target: {
    width: minTarget,
    minHeight: minTarget,
    marginLeft: -space.md,
    marginTop: -space.md,
    alignItems: "center",
    justifyContent: "center",
  },
  box: {
    width: 24,
    height: 24,
    borderRadius: 7,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  label: { ...typography.bodySm, flex: 1, paddingTop: 2 },
});
