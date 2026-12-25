import React, { useState } from "react";
import { Alert, Platform, StyleSheet, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Constants from "expo-constants";
import { Feather } from "@expo/vector-icons";
import { useCreateFeedback } from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { ChoiceChip } from "@/components/ui/ChoiceChip";
import { FormField } from "@/components/ui/FormField";
import { ListRow } from "@/components/ui/ListRow";
import { Screen } from "@/components/ui/Screen";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { spacing } from "@/constants/theme";

const categories = [
  { value: "bug", label: "App bug" },
  { value: "suggestion", label: "Suggestion" },
  { value: "other", label: "Other feedback" },
] as const;

export default function FeedbackScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const [category, setCategory] = useState<"bug" | "suggestion" | "other">("bug");
  const [message, setMessage] = useState("");
  const submitFeedback = useCreateFeedback();
  const tooShort = Array.from(message.trim()).length < 10;
  const submit = () => {
    if (tooShort || submitFeedback.isPending) return;
    submitFeedback.mutate({ data: {
      category,
      message: message.trim(),
      appVersion: Constants.expoConfig?.version,
      platform: Platform.OS === "android" ? "android" : Platform.OS === "ios" ? "ios" : "web",
    } }, {
      onSuccess: ({ feedback }) => {
        setMessage("");
        Alert.alert("Feedback received", `Thank you for helping improve MOVE Apayao. Your reference is #${feedback.id}.`, [
          { text: "Done", onPress: () => router.back() },
        ]);
      },
      onError: () => Alert.alert("Feedback wasn't sent", "Your message is still here. Check your connection and try again."),
    });
  };
  return (
    <KeyboardAvoidingView
      style={[styles.page, { backgroundColor: colors.background }]}
      behavior="padding"
      // The keyboard's height has the phone's bar in it, and the foot keeps clear of that bar already.
      keyboardVerticalOffset={-insets.bottom}
    >
      <Screen
        gap={spacing.lg}
        scrollViewProps={{ keyboardShouldPersistTaps: "handled" }}
        footer={
          <>
            {/* Here, not under the text field: the keyboard hides that place. */}
            <AppText variant="caption" tone="muted">At least 10 characters · {Array.from(message).length}/2,000</AppText>
            <Button
              title="Send feedback"
              size="lg"
              onPress={submit}
              loading={submitFeedback.isPending}
              disabled={tooShort}
              accessibilityHint={tooShort ? "At least 10 characters" : undefined}
              icon={<Feather name="send" size={18} color={tooShort ? colors.mutedForeground : colors.primaryForeground} />}
            />
          </>
        }
      >
        <ScreenHeader
          title="Send feedback"
          subtitle="Found an app problem or have an idea? Share it with the MOVE Apayao team."
          onBack={() => router.back()}
        />
        <View style={{ gap: spacing.sm }}>
          <AppText variant="label" accessibilityRole="header">Feedback type</AppText>
          <View style={styles.types} accessibilityRole="radiogroup" accessibilityLabel="Feedback type">
            {categories.map(item => (
              <ChoiceChip
                key={item.value}
                label={item.label}
                selected={category === item.value}
                disabled={submitFeedback.isPending}
                onPress={() => setCategory(item.value)}
              />
            ))}
          </View>
        </View>
        <FormField
          label="Your message"
          accessibilityLabel="Feedback message"
          value={message}
          onChangeText={setMessage}
          editable={!submitFeedback.isPending}
          maxLength={2000}
          multiline
          placeholder={category === "bug" ? "What happened, and what were you trying to do?" : "Tell us what could be better."}
          style={styles.message}
        />
        <ListRow
          appearance="card"
          icon="shield"
          title="Need to report a ride or safety issue?"
          subtitle="Report it to the MOVE Apayao team"
          onPress={() => router.push("/report" as never)}
        />
      </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  types: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  message: { minHeight: 180 },
});
