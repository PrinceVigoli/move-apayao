import React from "react";
import { ActivityIndicator, Modal, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChatPhotoImage, useChatPhoto } from "@/components/chat/ChatPhotoImage";
import { SosButton } from "@/components/SosButton";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { space, typography } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { PHOTO_INVALID_TEXT } from "@/lib/chat-copy";

interface PhotoPreviewProps {
  uri: string;
  source: "camera" | "gallery";
  /** The vehicle moves, or the chat takes no photo now: it cannot be sent, and is kept here. */
  locked: boolean;
  /** Why it cannot be sent. */
  problem: string | null;
  /** It is being made smaller. */
  preparing: boolean;
  onSend: () => void;
  onAgain: () => void;
  onCancel: () => void;
}

/** "Send this photo?" on the full screen, before anything leaves the phone. */
export function PhotoPreview(props: PhotoPreviewProps) {
  const { source, locked, problem, preparing } = props;
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const load = useChatPhoto({ uri: props.uri });
  const unreadable = load.state === "failed";
  const reason = unreadable ? PHOTO_INVALID_TEXT : problem;
  return (
    <Modal visible animationType="slide" statusBarTranslucent onRequestClose={props.onCancel}>
      <View
        accessibilityViewIsModal
        style={[
          styles.page,
          { backgroundColor: colors.background, paddingTop: insets.top + space.sm, paddingBottom: insets.bottom + space.md },
        ]}
      >
        <View style={styles.header}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>
            Send this photo?
          </Text>
          {/* This page covers the chat's own SOS button. */}
          <SosButton />
        </View>
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel="Your photo"
          style={[styles.photo, { backgroundColor: colors.muted }]}
        >
          <ChatPhotoImage load={load} contentFit="contain" style={StyleSheet.absoluteFill} />
          {load.state === "loading" ? <ActivityIndicator color={colors.primaryText} /> : null}
        </View>
        {reason ? <Notice tone="warning">{reason}</Notice> : null}
        <Button
          title="Send photo"
          size="lg"
          loading={preparing}
          disabled={locked || unreadable || preparing}
          onPress={props.onSend}
        />
        <Button
          title={source === "camera" ? "Retake" : "Choose another"}
          variant="outline"
          disabled={locked || preparing}
          onPress={props.onAgain}
        />
        <Button title="Cancel" variant="ghost" onPress={props.onCancel} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, paddingHorizontal: space.md, gap: space.sm },
  header: { flexDirection: "row", alignItems: "center", gap: space.sm },
  title: { ...typography.h3, flex: 1 },
  photo: { flex: 1, borderRadius: 16, overflow: "hidden", alignItems: "center", justifyContent: "center" },
});
