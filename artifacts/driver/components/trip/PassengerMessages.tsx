import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { minTarget, radius, space, typography } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import type { PassengerMessage } from "@/lib/passenger-messages";

/** What the passenger wrote, under the name. A tap opens the chat. */
export function PassengerMessages({
  messages,
  onOpen,
}: {
  messages: readonly PassengerMessage[];
  onOpen: () => void;
}) {
  const colors = useColors();
  if (messages.length === 0) return null;
  return (
    <View style={styles.list}>
      {messages.map((message) => (
        <Pressable
          key={message.id}
          onPress={onOpen}
          accessibilityRole="button"
          accessibilityLabel={message.a11y}
          style={({ pressed }) => [
            styles.message,
            { backgroundColor: pressed ? colors.muted : colors.background, borderColor: colors.border },
          ]}
        >
          <Text numberOfLines={message.lines} style={[styles.text, { color: colors.foreground }]}>
            {message.text}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: space.sm },
  message: {
    minHeight: minTarget,
    justifyContent: "center",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderWidth: 1,
    borderRadius: radius.md,
    // Towards the name: these are the passenger's words.
    borderTopLeftRadius: space.xs,
  },
  text: { ...typography.body },
});
