import React, { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ChoiceChip } from "@/components/ui/ChoiceChip";
import { FormField } from "@/components/ui/FormField";
import { Screen } from "@/components/ui/Screen";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { spacing } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { FAQ_GROUPS, searchFaq, type FaqGroupId } from "@/lib/faq";
import { contactSupport } from "@/lib/legal";
import { legalContact } from "@/lib/legal-view";

/** Common questions. The text is inside the app, so it opens with no signal. */
export default function FaqScreen() {
  const colors = useColors();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<FaqGroupId | null>("ejeep");
  const [openId, setOpenId] = useState<string | null>(FAQ_GROUPS[0]?.items[0]?.id ?? null);
  const results = searchFaq(query, group);

  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.page, { backgroundColor: colors.background }]}>
      <Screen gap={spacing.md} scrollViewProps={{ keyboardShouldPersistTaps: "handled" }}>
        <ScreenHeader
          title="Common questions"
          onBack={() => (router.canGoBack() ? router.back() : router.replace("/profile"))}
        />
        <FormField
          icon="search"
          placeholder="Search questions"
          value={query}
          onChangeText={(text) => {
            setQuery(text);
            // Typing searches every group.
            setGroup(null);
          }}
          returnKeyType="search"
          autoCorrect={false}
        />
        <View style={styles.chips}>
          {FAQ_GROUPS.map(({ id, title }) => (
            <ChoiceChip
              key={id}
              role="checkbox"
              label={title}
              selected={group === id}
              onPress={() => setGroup(group === id ? null : id)}
            />
          ))}
        </View>

        {results.length === 0 && (
          <AppText tone="muted" accessibilityLiveRegion="polite">
            No answer found. Try another word, or contact support.
          </AppText>
        )}
        {results.map(({ group: id, items }) => (
          <View key={id} style={styles.group}>
            <SectionHeader title={FAQ_GROUPS.find((g) => g.id === id)?.title ?? ""} size="label" />
            <Card style={styles.card}>
              {items.map((item, i) => {
                const open = item.id === openId;
                return (
                  <View
                    key={item.id}
                    style={i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }}
                  >
                    <Pressable
                      onPress={() => setOpenId(open ? null : item.id)}
                      accessibilityRole="button"
                      accessibilityLabel={item.q}
                      accessibilityState={{ expanded: open }}
                      style={({ pressed }) => [styles.question, { opacity: pressed ? 0.7 : 1 }]}
                    >
                      <AppText variant="bodyStrong" style={styles.flex}>
                        {item.q}
                      </AppText>
                      <Feather name={open ? "minus" : "plus"} size={20} color={colors.primaryStrong} />
                    </Pressable>
                    {open && <AppText style={styles.answer}>{item.a}</AppText>}
                  </View>
                );
              })}
            </Card>
          </View>
        ))}

        <View style={styles.foot}>
          <AppText center>{"Didn't find your answer?"}</AppText>
          <Button title="Contact support" variant="outline" onPress={contactSupport} />
          <AppText variant="bodySm" tone="muted" center selectable>
            {legalContact("support").email}
          </AppText>
        </View>
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  flex: { flex: 1 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  group: { gap: spacing.xs },
  card: { paddingVertical: spacing.xxs },
  question: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingVertical: spacing.sm },
  answer: { paddingBottom: spacing.md },
  foot: { gap: spacing.xs, marginTop: spacing.sm },
});
