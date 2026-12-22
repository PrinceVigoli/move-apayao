import { Stack, useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";
import { useColors } from "@/hooks/useColors";
import { StateView } from "@/components/ui/StateView";

export default function NotFoundScreen() {
  const colors = useColors();
  const router = useRouter();

  return (
    <>
      <Stack.Screen options={{ title: "Page not found" }} />
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <StateView
          kind="empty"
          icon="compass"
          title="Page not found"
          body="This screen doesn't exist. Go back to the home screen to keep driving."
          action={{ title: "Go to home", variant: "default", onPress: () => router.navigate("/") }}
          fill
        />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
});
