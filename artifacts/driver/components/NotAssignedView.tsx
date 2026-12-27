import React, { useEffect, useRef, useState } from "react";
import { Linking, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { StateView } from "@/components/ui/StateView";
import { SosButton } from "@/components/SosButton";
import { space, typography } from "@/constants/theme";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { useColors } from "@/hooks/useColors";
import { APP_VARIANT } from "@/lib/app-variant";
import { openSupportEmail } from "@/lib/legal";
import type { DataQuery } from "@/lib/lgu-signal";
import { useIsOffline } from "@/lib/network";
import { checkNow, notAssignedView } from "@/lib/not-assigned";
import { useOfficePhone } from "@/lib/office-phone";
import { OFFLINE_ACTION_MESSAGE } from "@/lib/offline-errors";
import { shiftWords } from "@/lib/shift-words";
import { dutyBusy } from "@/lib/shown-duty";

const WORDS = shiftWords(APP_VARIANT);
/** "Checked just now" is only true for a while. */
const ANSWER_SHOWN_MS = 30_000;

/**
 * LGU home for a driver the office has not assigned yet: who to ask, and a
 * check that always says what it found. `onCheck` asks the server again; when
 * it finds an assignment the parent shows that instead. `onEndDuty`: the
 * parent asks first.
 */
export function NotAssignedView({
  mode,
  onCheck,
  onEndDuty,
}: {
  mode: "ejeep" | "etrike";
  onCheck: () => Promise<DataQuery>;
  onEndDuty?: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const driver = useDriverStatus();
  const offline = useIsOffline();
  const officePhone = useOfficePhone();
  const view = notAssignedView({ mode, supportPhone: officePhone, onDuty: driver.duty === "on" });
  const [checking, setChecking] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!answer) return;
    const timer = setTimeout(() => setAnswer(null), ANSWER_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [answer]);

  const check = async () => {
    // Without signal the request waits, and so would the spinner.
    if (offline) {
      setAnswer(OFFLINE_ACTION_MESSAGE);
      return;
    }
    if (inFlight.current) return;
    inFlight.current = true;
    setChecking(true);
    setAnswer(null);
    try {
      setAnswer(await checkNow(onCheck));
    } finally {
      inFlight.current = false;
      setChecking(false);
    }
  };

  const contact = () => {
    const opened = view.contact.url ? Linking.openURL(view.contact.url) : openSupportEmail();
    opened.catch(() => setAnswer(view.contact.failed));
  };

  const shown = checking && offline ? OFFLINE_ACTION_MESSAGE : answer;
  return (
    <View style={{ flex: 1, backgroundColor: colors.background, paddingTop: insets.top }}>
      <ScrollView
        contentContainerStyle={[styles.page, { paddingTop: space.lg, paddingBottom: insets.bottom + 120 }]}
      >
        <StateView
          kind="empty"
          icon={mode === "etrike" ? "map" : "calendar"}
          title={view.title}
          body={view.body}
          leading={<SosButton style={{ alignSelf: "center", marginBottom: space.md }} />}
        />
        <View style={styles.actions}>
          {driver.error && <Notice tone="error">{driver.error}</Notice>}
          <Button title={view.contact.title} size="lg" onPress={contact} wrap />
          <Button
            title="Check again"
            variant="outline"
            size="lg"
            onPress={() => void check()}
            loading={checking && !offline}
          />
          <Text accessibilityLiveRegion="polite" style={[styles.answer, { color: colors.foreground }]}>
            {shown ?? ""}
          </Text>
          {view.endDuty && (
            <Button
              title={WORDS.end}
              variant="outline"
              size="lg"
              onPress={onEndDuty ?? (() => void driver.goOffline())}
              loading={dutyBusy(driver)}
            />
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, justifyContent: "center", paddingHorizontal: space.screenX },
  actions: { gap: space.md, width: "100%", maxWidth: 420, alignSelf: "center" },
  answer: { ...typography.body, textAlign: "center", minHeight: 22 },
});
