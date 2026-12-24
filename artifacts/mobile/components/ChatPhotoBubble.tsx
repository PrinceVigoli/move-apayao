import React from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import { ChatPhotoImage, useChatPhoto, type ChatPhotoRef } from "@/components/ChatPhotoImage";
import { AppText } from "@/components/ui/AppText";
import { radius, spacing } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { photoAccessibilityLabel, photoLoadNote } from "@/lib/chat-copy";
import { photoBox } from "@/lib/chat-photo-core";

interface ChatPhotoBubbleProps {
  photo: ChatPhotoRef;
  width: number | null;
  height: number | null;
  mine: boolean;
  /** "Ramon" or "you", for the screen reader. */
  sender: string;
  time: string;
  /** "Seen", "Sending…" and so on, for the screen reader. */
  state: string | null;
  onOpen: () => void;
  onLongPress?: () => void;
  accessibilityActions?: AccessibilityActionInfo[];
  onAccessibilityAction?: (e: AccessibilityActionEvent) => void;
  /** Set for a photo that was not sent: what a tap does then. */
  unsent?: { hint: string; onPress: () => void };
  sending?: boolean;
}

/** One photo in the chat. A tap opens it on the full screen. */
export function ChatPhotoBubble(props: ChatPhotoBubbleProps) {
  const { mine, unsent } = props;
  const colors = useColors();
  const load = useChatPhoto(props.photo);
  const note = photoLoadNote(load.state);
  const again = load.state === "no_signal" || load.state === "failed";
  const tap = unsent
    ? unsent
    : again
      ? { hint: "Double tap to load it again", onPress: load.retry }
      : load.state === "gone"
        ? null
        : { hint: "Double tap to see it on the full screen", onPress: props.onOpen };
  return (
    <Pressable
      onPress={tap?.onPress}
      onLongPress={props.onLongPress}
      delayLongPress={350}
      accessible
      accessibilityRole={tap ? "imagebutton" : "image"}
      accessibilityLabel={photoAccessibilityLabel({
        sender: props.sender,
        time: props.time,
        state: [props.state, note].filter(Boolean).join(". ") || null,
      })}
      accessibilityHint={tap?.hint}
      accessibilityActions={props.accessibilityActions}
      onAccessibilityAction={props.onAccessibilityAction}
      style={[
        styles.bubble,
        mine ? styles.mine : styles.theirs,
        {
          backgroundColor: mine && !unsent ? colors.primary : colors.card,
          borderColor: unsent ? colors.destructive : mine ? colors.primary : colors.border,
          opacity: props.sending ? 0.75 : 1,
        },
      ]}
    >
      <View style={[styles.photo, photoBox(props.width, props.height), { backgroundColor: colors.muted }]}>
        {note ? (
          <View style={styles.note}>
            <Feather name="image" size={22} color={colors.mutedForeground} />
            <AppText variant="caption" center>
              {note}
            </AppText>
            {again && !unsent && (
              <AppText variant="caption" tone="primary" center>
                Tap to try again
              </AppText>
            )}
          </View>
        ) : (
          <>
            <ChatPhotoImage load={load} contentFit="cover" />
            {load.state === "loading" && <ActivityIndicator color={colors.primary} />}
          </>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bubble: { borderRadius: radius.lg, borderWidth: 1, padding: 4 },
  mine: { borderBottomRightRadius: 6 },
  theirs: { borderBottomLeftRadius: 6 },
  photo: { borderRadius: radius.md, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  note: { alignItems: "center", gap: spacing.xxs, padding: spacing.xs },
});
