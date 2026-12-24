import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { Card } from "@/components/ui/Card";
import { space, typography } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { nextOpenFaq, type FaqItem } from "@/lib/faq-content";

/** Questions; a tap shows the answer below, one at a time. */
export function FaqList({ items }: { items: readonly FaqItem[] }) {
  const colors = useColors();
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <View style={styles.list}>
      {items.map((item) => {
        const open = item.id === openId;
        return (
          <Card key={item.id} style={styles.card}>
            <Pressable
              onPress={() => setOpenId((id) => nextOpenFaq(id, item.id))}
              accessibilityRole="button"
              accessibilityLabel={item.q}
              accessibilityHint={open ? "Hides the answer" : "Shows the answer"}
              accessibilityState={{ expanded: open }}
              style={styles.question}
            >
              <Text style={[styles.questionText, { color: colors.foreground }]}>{item.q}</Text>
              <Feather name={open ? "chevron-up" : "chevron-down"} size={20} color={colors.mutedForeground} />
            </Pressable>
            {open ? <Text style={[styles.answer, { color: colors.foreground }]}>{item.a}</Text> : null}
          </Card>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: space.sm },
  card: { padding: 0 },
  question: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: 56,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  questionText: { ...typography.bodyStrong, flex: 1 },
  answer: { ...typography.body, paddingHorizontal: space.lg, paddingBottom: space.lg },
});
