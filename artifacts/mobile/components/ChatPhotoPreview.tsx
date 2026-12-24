import React from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { ChatPhotoImage, useChatPhoto } from "@/components/ChatPhotoImage";
import { AppText } from "@/components/ui/AppText";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { radius, spacing } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import type { PhotoSource } from "@/lib/chat-photo";

interface ChatPhotoPreviewProps {
  uri: string;
  source: PhotoSource;
  /** Why it cannot go now (the chat closed, three photos wait), or null. */
  blocked: string | null;
  /** Why the last try did not work. */
  problem: string | null;
  preparing: boolean;
  onSend: () => void;
  onAgain: () => void;
  onCancel: () => void;
}

/** "Send this photo?", before anything leaves the phone. */
export function ChatPhotoPreview(props: ChatPhotoPreviewProps) {
  const { source, blocked, preparing, onCancel } = props;
  const colors = useColors();
  const load = useChatPhoto({ uri: props.uri });
  const reason = blocked ?? props.problem;
  const off = blocked !== null || preparing;
  return (
    <Modal visible transparent animationType="slide" onRequestClose={() => !preparing && onCancel()}>
      <BottomSheet>
        <ScrollView>
          <View style={styles.head}>
            <View style={[styles.photo, { backgroundColor: colors.muted }]}>
              <ChatPhotoImage load={load} contentFit="cover" />
            </View>
            <AppText variant="bodyStrong" accessibilityRole="header" style={styles.title}>
              Send this photo?
            </AppText>
          </View>
          {reason !== null && <InlineNotice tone="warning">{reason}</InlineNotice>}
          <Row icon="send" label="Send photo" color={colors.primary} busy={preparing} disabled={off} onPress={props.onSend} />
          <Row
            icon={source === "camera" ? "camera" : "image"}
            label={source === "camera" ? "Retake" : "Choose another"}
            color={colors.foreground}
            disabled={off}
            onPress={props.onAgain}
          />
          <Row label="Cancel" color={colors.mutedForeground} last onPress={onCancel} />
        </ScrollView>
      </BottomSheet>
    </Modal>
  );
}

function Row({
  icon,
  label,
  color,
  busy = false,
  disabled = false,
  last = false,
  onPress,
}: {
  icon?: React.ComponentProps<typeof Feather>["name"];
  label: string;
  color: string;
  busy?: boolean;
  disabled?: boolean;
  last?: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, busy }}
      style={({ pressed }) => [
        styles.row,
        { borderBottomColor: colors.border, borderBottomWidth: last ? 0 : 1 },
        pressed && { backgroundColor: colors.secondary },
        disabled && { opacity: 0.5 },
      ]}
    >
      {busy ? <ActivityIndicator color={color} /> : icon && <Feather name={icon} size={20} color={color} />}
      <AppText variant="bodyStrong" style={{ color }}>
        {label}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginBottom: spacing.sm },
  photo: { width: 110, height: 80, borderRadius: radius.sm, overflow: "hidden" },
  title: { flex: 1 },
  row: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingHorizontal: spacing.xxs },
});
