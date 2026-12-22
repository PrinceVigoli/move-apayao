import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { font, space, typography } from "@/constants/theme";
import { APP_DISPLAY_NAME } from "@/lib/app-variant";

export function BrandHero({ compact = false }: { compact?: boolean }) {
  const colors = useColors();
  return (
    <View style={[styles.wrap, compact && styles.compact]}>
      <View style={[styles.mark, { borderColor: colors.accent }]}>
        <Feather
          name="navigation"
          size={compact ? 26 : 34}
          color={colors.foreground}
        />
      </View>
      <Text style={[styles.brand, { color: colors.foreground }]}>
        {APP_DISPLAY_NAME.replace(/ Driver$/, "")}{" "}
        <Text style={{ color: colors.accent }}>Driver</Text>
      </Text>
      {!compact && (
        <Text style={[styles.tagline, { color: colors.mutedForeground }]}>
          Professional mobility for Apayao.
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", paddingTop: 30, paddingBottom: space.xxl },
  compact: { paddingTop: space.sm, paddingBottom: 14 },
  mark: {
    width: 76,
    height: 76,
    borderRadius: 38,
    borderWidth: 3,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  brand: { ...typography.title, fontSize: 27, lineHeight: 33, letterSpacing: -0.8, textAlign: "center" },
  tagline: { ...typography.caption, fontFamily: font.regular, marginTop: 6 },
});
