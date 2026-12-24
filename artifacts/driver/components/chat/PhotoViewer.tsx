import React from "react";
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChatPhotoImage, useChatPhoto, type ChatPhotoRef } from "@/components/chat/ChatPhotoImage";
import { SosButton } from "@/components/SosButton";
import { Button } from "@/components/ui/Button";
import { minTarget, space, typography } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";

interface PhotoViewerProps {
  /** Null: closed. */
  photo: ChatPhotoRef | null;
  onClose: () => void;
}

/** One chat photo on the full screen. */
export function PhotoViewer({ photo, onClose }: PhotoViewerProps) {
  if (!photo) return null;
  return <OpenPhoto photo={photo} onClose={onClose} />;
}

function OpenPhoto({ photo, onClose }: { photo: ChatPhotoRef; onClose: () => void }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const load = useChatPhoto(photo);
  return (
    <Modal visible animationType="fade" statusBarTranslucent onRequestClose={onClose}>
      <View
        accessibilityViewIsModal
        style={[styles.page, { backgroundColor: colors.background, paddingTop: insets.top + space.sm, paddingBottom: insets.bottom }]}
      >
        <View style={styles.header}>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Back to chat"
            hitSlop={4}
            style={styles.back}
          >
            <Feather name="chevron-left" size={26} color={colors.foreground} />
          </Pressable>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>
            Photo
          </Text>
          {/* This page covers the chat's own SOS button. */}
          <SosButton />
        </View>
        <View style={styles.photo}>
          {load.state === "failed" || load.state === "gone" ? (
            <>
              <Text style={[styles.note, { color: colors.foreground }]}>
                {load.state === "gone" ? "Photo removed" : "Photo not loaded"}
              </Text>
              {load.state === "failed" ? <Button title="Try again" variant="outline" onPress={load.retry} /> : null}
            </>
          ) : (
            <>
              <ChatPhotoImage load={load} contentFit="contain" style={StyleSheet.absoluteFill} />
              {load.state === "loading" ? <ActivityIndicator color={colors.primaryText} /> : null}
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingLeft: space.xs,
    paddingRight: space.md,
    paddingBottom: space.sm,
  },
  back: { width: minTarget, height: minTarget, alignItems: "center", justifyContent: "center" },
  title: { ...typography.h3, flex: 1 },
  photo: { flex: 1, alignItems: "center", justifyContent: "center", gap: space.md },
  note: { ...typography.bodyStrong },
});
