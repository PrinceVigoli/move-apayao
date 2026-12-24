import React from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useGetProfile } from "@workspace/api-client-react";
import { FaqList } from "@/components/FaqList";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { space } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { APP_VARIANT } from "@/lib/app-variant";
import { driverModeFor } from "@/lib/driver-mode";
import { driverFaq } from "@/lib/faq-content";

/** "Common questions", from Profile. Works with no signal. */
export default function FaqScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { data } = useGetProfile();
  const mode = driverModeFor(APP_VARIANT, data?.driverProfile?.serviceClass);
  return (
    <View style={[styles.page, { backgroundColor: colors.background }]}>
      <ScreenHeader title="Common questions" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={{ padding: space.screenX, paddingBottom: insets.bottom + space.xxxl }}>
        <FaqList items={driverFaq(APP_VARIANT, mode === "ctrike" ? null : mode)} />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({ page: { flex: 1 } });
