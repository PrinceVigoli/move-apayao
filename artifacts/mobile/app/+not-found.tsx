import { Link, Stack } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { MIN_TARGET, radius, spacing } from "@/constants/theme";

export default function NotFoundScreen() {
  const colors = useColors();

  return (
    <>
      <Stack.Screen options={{ title: "Not found" }} />
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <View style={[styles.icon, { backgroundColor: colors.secondary }]}>
          <Feather name="compass" size={28} color={colors.primaryStrong} />
        </View>
        <AppText variant="headline" center accessibilityRole="header">
          This screen doesn&apos;t exist.
        </AppText>
        <AppText variant="bodySm" tone="muted" center>
          The link may be old or mistyped.
        </AppText>

        <Link href="/" asChild>
          <Pressable
            accessibilityRole="link"
            style={({ pressed }) => [
              styles.link,
              { backgroundColor: pressed ? colors.primaryStrong : colors.primary },
            ]}
          >
            <AppText variant="bodyStrong" tone="onPrimary">
              Go to home screen
            </AppText>
          </Pressable>
        </Link>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: spacing.lg,
    gap: spacing.xs,
  },
  icon: {
    width: 64,
    height: 64,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: spacing.xs,
  },
  link: {
    marginTop: spacing.md,
    minHeight: MIN_TARGET,
    paddingHorizontal: spacing.xl,
    borderRadius: radius.lg,
    alignItems: "center",
    justifyContent: "center",
  },
});
