import React, { useState } from "react";
import { ActivityIndicator, Modal, StyleSheet, View } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChatPhotoImage, useChatPhoto, type ChatPhotoRef } from "@/components/ChatPhotoImage";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { spacing } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { photoLoadNote } from "@/lib/chat-copy";
import { moveZoom, type Zoom } from "@/lib/chat-photo-core";

interface ChatPhotoViewerProps {
  photo: ChatPhotoRef;
  /** "Photo from Ramon". */
  title: string;
  onClose: () => void;
}

/** One chat photo on the full screen. Two fingers make it bigger, one moves it. */
export function ChatPhotoViewer({ photo, title, onClose }: ChatPhotoViewerProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const load = useChatPhoto(photo);
  const note = photoLoadNote(load.state);
  const [page, setPage] = useState({ width: 0, height: 0 });
  const zoom = useSharedValue<Zoom>({ scale: 1, x: 0, y: 0 });

  const pinch = Gesture.Pinch().onChange((e) => {
    const around = { aroundX: e.focalX - page.width / 2, aroundY: e.focalY - page.height / 2 };
    zoom.set(moveZoom(zoom.get(), { factor: e.scaleChange, ...around }, page));
  });
  const pan = Gesture.Pan().onChange((e) => {
    zoom.set(moveZoom(zoom.get(), { dx: e.changeX, dy: e.changeY }, page));
  });
  const zoomed = useAnimatedStyle(() => {
    const { scale, x, y } = zoom.get();
    return { transform: [{ translateX: x }, { translateY: y }, { scale }] };
  });

  return (
    <Modal visible animationType="fade" presentationStyle="fullScreen" onRequestClose={onClose}>
      {/* A Modal is its own window on Android: gestures need a root in it. */}
      <GestureHandlerRootView style={[styles.fill, { backgroundColor: colors.background }]}>
        <AppText
          variant="headline"
          accessibilityRole="header"
          style={[styles.title, { paddingTop: insets.top + spacing.sm }]}
        >
          {title}
        </AppText>
        {note ? (
          <View style={[styles.fill, styles.center]}>
            <AppText variant="bodyStrong" center>
              {note}
            </AppText>
            {load.state !== "gone" && <Button title="Try again" variant="outline" onPress={load.retry} />}
          </View>
        ) : (
          <GestureDetector gesture={Gesture.Simultaneous(pinch, pan)}>
            <View
              collapsable={false}
              onLayout={({ nativeEvent: { layout } }) => setPage({ width: layout.width, height: layout.height })}
              accessible
              accessibilityRole="image"
              accessibilityLabel={title}
              style={[styles.fill, styles.center]}
            >
              <Animated.View style={[StyleSheet.absoluteFill, zoomed]}>
                <ChatPhotoImage load={load} contentFit="contain" />
              </Animated.View>
              {load.state === "loading" && <ActivityIndicator color={colors.primary} />}
            </View>
          </GestureDetector>
        )}
        <Button
          title="Close"
          variant="secondary"
          size="lg"
          onPress={onClose}
          style={[styles.close, { marginBottom: insets.bottom + spacing.md }]}
        />
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { alignItems: "center", justifyContent: "center", gap: spacing.md, overflow: "hidden" },
  title: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
  close: { marginHorizontal: spacing.lg, marginTop: spacing.sm },
});
