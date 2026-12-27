import React from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/ui/Button";
import { useColors } from "@/hooks/useColors";
import { websiteDownloadUrl } from "@/lib/driver-mode";
import { LEGAL_BASE_URL } from "@/lib/legal";
import {
  GET_OTHER_APP_LABEL,
  WRONG_APP_BODY,
  WRONG_APP_TITLE,
} from "@/lib/wrong-app";

/** Opens the website's download section, where the other driver app is offered. */
function openOtherAppDownload(): void {
  Linking.openURL(websiteDownloadUrl(LEGAL_BASE_URL)).catch(() => undefined);
}

/**
 * Wrong-app notice. Full screen when `onSignOut` is given (a signed-in
 * account); `inline` renders just the message and Get button for the login
 * screen, where there is no session to sign out of.
 */
export function WrongAppGate({
  onSignOut,
  inline = false,
  sos,
}: {
  onSignOut?: () => void;
  inline?: boolean;
  /** Slot for the SOS button (Task 44): SOS stays reachable on every gate. */
  sos?: React.ReactNode;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const content = (
    <>
      {!inline && sos}
      <Feather name="alert-circle" size={inline ? 28 : 44} color={colors.destructiveText} />
      <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>
        {WRONG_APP_TITLE}
      </Text>
      <Text style={[styles.body, { color: colors.mutedForeground }]}>{WRONG_APP_BODY}</Text>
      <Button title={GET_OTHER_APP_LABEL} size="lg" onPress={openOtherAppDownload} style={styles.button} />
      {onSignOut && (
        <Button title="Sign out" variant="outline" size="lg" onPress={onSignOut} style={styles.button} />
      )}
    </>
  );
  if (inline) {
    return (
      <View style={[styles.inline, { borderColor: colors.destructive }]}>{content}</View>
    );
  }
  return (
    <View
      style={[
        styles.page,
        {
          backgroundColor: colors.background,
          paddingTop: insets.top + 24,
          paddingBottom: insets.bottom + 24,
        },
      ]}
    >
      {content}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 28, gap: 12 },
  inline: { alignItems: "center", gap: 10, borderWidth: 1, borderRadius: 14, padding: 16, marginTop: 12 },
  title: { fontSize: 22, fontFamily: "Inter_700Bold", textAlign: "center", marginTop: 8 },
  body: { fontSize: 15, lineHeight: 22, fontFamily: "Inter_400Regular", textAlign: "center", marginBottom: 8 },
  button: { alignSelf: "stretch" },
});
