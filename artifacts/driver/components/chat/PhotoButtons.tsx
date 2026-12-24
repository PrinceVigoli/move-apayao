import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { minTarget } from "@/constants/theme";

interface PhotoButtonsProps {
  enabled: boolean;
  /** Why they are off; also shown under the message box. */
  hint: string | null;
  onCamera: () => void;
  onGallery: () => void;
}

/** The camera and the gallery, left of the chat's message box. */
export function PhotoButtons({ enabled, hint, onCamera, onGallery }: PhotoButtonsProps) {
  const colors = useColors();
  const button = (icon: "camera" | "image", label: string, onPress: () => void) => (
    <Pressable
      onPress={onPress}
      disabled={!enabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint ?? undefined}
      accessibilityState={{ disabled: !enabled }}
      style={({ pressed }) => [
        styles.button,
        { borderColor: enabled ? colors.borderStrong : colors.border },
        pressed && { backgroundColor: colors.muted },
      ]}
    >
      <Feather name={icon} size={22} color={enabled ? colors.primaryText : colors.mutedForeground} />
    </Pressable>
  );
  return (
    <View style={styles.row}>
      {button("camera", "Take a photo", onCamera)}
      {button("image", "Choose a photo", onGallery)}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: 6, alignItems: "center", minHeight: minTarget + 4 },
  button: {
    width: minTarget,
    height: minTarget,
    borderRadius: minTarget / 2,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});
