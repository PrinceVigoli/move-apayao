import React, { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { Trip } from "@workspace/api-client-react";
import { AppText } from "@/components/ui";
import { radius, spacing } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { searchTime } from "@/lib/search-time";

/**
 * How long we search for a driver, with a thin line that fills with the time.
 *
 * Keep it out of a live region: Android may read the whole region again each
 * time the line grows.
 */
export function SearchTime({
  trip,
  answeredAt,
  visible,
}: {
  trip: Trip;
  /** When the answer with this ride came. */
  answeredAt: number;
  /** The page is in front. Behind another one the clock rests. */
  visible: boolean;
}) {
  const colors = useColors();
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!visible) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [visible]);

  const time = searchTime(trip, nowMs - answeredAt);
  if (!time) return null;
  return (
    <View style={styles.wrap}>
      <AppText variant="body" tone="muted">
        {time.text}
      </AppText>
      <View style={[styles.track, { backgroundColor: colors.border }]}>
        <View style={[styles.done, { width: `${time.share * 100}%`, backgroundColor: colors.primary }]} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.xs },
  track: { height: 3, borderRadius: radius.pill, overflow: "hidden" },
  done: { height: 3 },
});
