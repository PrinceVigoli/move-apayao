import React from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import { ChatPhotoImage, useChatPhoto, type ChatPhotoRef } from "@/components/chat/ChatPhotoImage";
import { radius, space, typography } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { photoBox } from "@/lib/chat-photo-core";

interface PhotoBubbleProps {
  photo: ChatPhotoRef;
  /** The photo's own size; null while it is still on this phone. */
  width: number | null;
  height: number | null;
  /** "failed": this phone could not send it. */
  state: "sent" | "sending" | "failed";
  mine: boolean;
  accessibilityLabel: string;
  accessibilityActions?: AccessibilityActionInfo[];
  onAccessibilityAction?: (e: AccessibilityActionEvent) => void;
  onOpen: () => void;
  /** Tap on a photo that was not sent: send it again, or say why not. */
  onRetry?: () => void;
  onLongPress?: () => void;
}

/** One photo in the chat. A tap opens it on the full screen. */
export function PhotoBubble(props: PhotoBubbleProps) {
  const colors = useColors();
  const load = useChatPhoto(props.photo);
  const unsent = props.state === "failed";
  const note = load.state === "gone" ? "Photo removed" : load.state === "failed" ? "Photo not loaded" : null;
  const press = unsent
    ? props.onRetry
    : load.state === "failed"
      ? load.retry
      : load.state === "gone"
        ? undefined
        : props.onOpen;
  const hint = unsent
    ? "Double tap for the next step"
    : load.state === "failed"
      ? "Double tap to load it again"
      : load.state === "gone"
        ? undefined
        : "Opens the photo on the full screen";
  return (
    <Pressable
      onPress={press}
      onLongPress={props.onLongPress}
      delayLongPress={350}
      accessible
      accessibilityRole={press ? "imagebutton" : "image"}
      accessibilityLabel={note ? `${props.accessibilityLabel} ${note}` : props.accessibilityLabel}
      accessibilityHint={hint}
      accessibilityActions={props.accessibilityActions}
      onAccessibilityAction={props.onAccessibilityAction}
      style={[
        styles.bubble,
        photoBox(props.width, props.height),
        props.mine ? styles.mine : styles.theirs,
        {
          backgroundColor: colors.muted,
          borderColor: unsent ? colors.destructiveText : colors.border,
          borderStyle: props.state === "sending" ? "dashed" : "solid",
        },
      ]}
    >
      {note ? (
        <View style={styles.center}>
          <Feather name="image" size={22} color={colors.mutedForeground} />
          <Text style={[styles.note, { color: colors.foreground }]}>{note}</Text>
          {load.state === "failed" && !unsent ? (
            <Text style={[styles.note, { color: colors.primaryText }]}>Tap to try again</Text>
          ) : null}
        </View>
      ) : (
        <>
          <ChatPhotoImage load={load} contentFit="cover" style={StyleSheet.absoluteFill} />
          {load.state === "loading" ? <ActivityIndicator color={colors.primaryText} /> : null}
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bubble: { borderRadius: 18, borderWidth: 1, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  mine: { borderBottomRightRadius: radius.sm },
  theirs: { borderBottomLeftRadius: radius.sm },
  center: { alignItems: "center", gap: space.xs, padding: space.sm },
  note: { ...typography.caption, textAlign: "center" },
});
