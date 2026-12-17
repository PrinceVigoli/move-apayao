import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { getGetMyWellnessQueryKey, useGetMyWellness } from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { useSessionData } from "@/hooks/useSessionData";
import { APP_VARIANT } from "@/lib/app-variant";
import { showWellnessProfileRow, wellnessRowStatus } from "@/lib/wellness-view";

/**
 * Profile → "Driver wellness" (Part 13, Task 31). E-Jeep build only, for an
 * e-jeep driver, shown while the superadmin's switch is on, and also while
 * it is off if the driver has consent, a linked watch or a pending code
 * (controller ruling, review I1), with the status "Paused", so "Turn off and
 * delete" stays reachable. The status is fetched each app session and never
 * saved to disk (rule 16; denied in lib/query-persist-rules.ts), so the row
 * is never decided from a restored cache.
 */
export function WellnessProfileRow({ serviceClass }: { serviceClass: string | null | undefined }) {
  // APP_VARIANT is fixed per build, so this never changes hook order.
  if (APP_VARIANT !== "ejeep") return null;
  return <Row serviceClass={serviceClass} />;
}

function Row({ serviceClass }: { serviceClass: string | null | undefined }) {
  const colors = useColors();
  const router = useRouter();
  const enabled = serviceClass === "ejeep";
  const query = useGetMyWellness({
    query: { queryKey: getGetMyWellnessQueryKey(), enabled, retry: 1 },
  });
  const wellness = useSessionData(query, enabled);
  if (!showWellnessProfileRow({ appVariant: APP_VARIANT, serviceClass, wellness }) || !wellness) return null;
  const status = wellnessRowStatus(wellness);

  return (
    <Pressable
      onPress={() => router.push("/wellness" as never)}
      accessibilityRole="button"
      accessibilityLabel={`Driver wellness, ${status}`}
      accessibilityHint="Opens wellness sharing with your Garmin watch"
      style={[styles.row, { borderColor: colors.border }]}
    >
      <Feather name="heart" size={18} color={colors.primaryStrong} />
      <View style={styles.text}>
        <Text style={[styles.label, { color: colors.foreground }]}>Driver wellness</Text>
        <Text style={[styles.status, { color: colors.mutedForeground }]}>{status}</Text>
      </View>
      <Feather name="chevron-right" size={18} color={colors.mutedForeground} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 52,
    marginBottom: 20,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  text: { flex: 1 },
  label: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  status: { fontSize: 13, fontFamily: "Inter_400Regular", marginTop: 2 },
});
