import React from "react";
import { StyleSheet } from "react-native";
import { useRouter } from "expo-router";
import {
  getGetMyWellnessLeftoverQueryKey,
  getGetMyWellnessQueryKey,
  useGetMyWellness,
  useGetMyWellnessLeftover,
} from "@workspace/api-client-react";
import { Card } from "@/components/ui/Card";
import { ListRow } from "@/components/ui/ListRow";
import { space } from "@/constants/theme";
import { useSessionData } from "@/hooks/useSessionData";
import { APP_VARIANT } from "@/lib/app-variant";
import {
  TRIKE_WELLNESS_ROW_STATUS,
  showTrikeWellnessRow,
  showWellnessProfileRow,
  wellnessDeleteOnly,
  wellnessRowStatus,
} from "@/lib/wellness-view";

/**
 * Profile → "Driver wellness" (Part 13, Task 31). E-Jeep build: for an
 * e-jeep driver, shown while the superadmin's switch is on, and also while
 * it is off if the driver has consent, a linked watch or a pending code
 * (controller ruling, review I1), with the status "Paused", so "Turn off and
 * delete" stays reachable.
 *
 * Delete-only path (the C-trike build, or an e-trike account in the LGU
 * build, ruling C5): only for a driver moved from e-jeep who still has
 * wellness data (the yes/no leftover check), so they can delete it there;
 * hidden otherwise and while the check fails.
 *
 * Either status is fetched each app session and never saved to disk (rule
 * 16; denied in lib/query-persist-rules.ts), so the row is never decided
 * from a restored cache.
 */
export function WellnessProfileRow({ serviceClass }: { serviceClass: string | null | undefined }) {
  // The path depends on the build and the service class. Row and TrikeRow are
  // separate components, so a class change remounts and never reorders hooks.
  if (wellnessDeleteOnly(APP_VARIANT, serviceClass)) return <TrikeRow serviceClass={serviceClass} />;
  return <Row serviceClass={serviceClass} />;
}

function Row({ serviceClass }: { serviceClass: string | null | undefined }) {
  const enabled = serviceClass === "ejeep";
  const query = useGetMyWellness({
    query: { queryKey: getGetMyWellnessQueryKey(), enabled, retry: 1 },
  });
  const wellness = useSessionData(query, enabled);
  if (!showWellnessProfileRow({ appVariant: APP_VARIANT, serviceClass, wellness }) || !wellness) return null;
  return <RowView status={wellnessRowStatus(wellness)} hint="Opens wellness sharing with your Garmin watch" />;
}

function TrikeRow({ serviceClass }: { serviceClass: string | null | undefined }) {
  // Profile passes a service class only for a signed-in driver.
  const enabled = serviceClass != null;
  const query = useGetMyWellnessLeftover({
    query: { queryKey: getGetMyWellnessLeftoverQueryKey(), enabled, retry: 1 },
  });
  const leftover = useSessionData(query, enabled);
  if (!showTrikeWellnessRow({ deleteOnly: true, leftover })) return null;
  return <RowView status={TRIKE_WELLNESS_ROW_STATUS} hint="Opens a screen where you can delete your wellness data" />;
}

function RowView({ status, hint }: { status: string; hint: string }) {
  const router = useRouter();
  return (
    <Card padding={space.sm} style={styles.card}>
      <ListRow
        icon="heart"
        label="Driver wellness"
        value={status}
        onPress={() => router.push("/wellness" as never)}
        accessibilityLabel={`Driver wellness, ${status}`}
        accessibilityHint={hint}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { paddingVertical: space.xs, marginTop: space.md },
});
