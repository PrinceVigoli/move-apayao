import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { spacing } from "@/constants/theme";
import type { EtrikeWaitView } from "@/lib/etrike-wait";

export interface EtrikeWaitPanelProps {
  /** The wait's state and copy, from `etrikeWaitView`. */
  view: EtrikeWaitView;
  /** The chosen place in words; null when none is chosen. */
  place: string | null;
  /** Another place was chosen while a wait is live. */
  moving: boolean;
  /** Why nothing can be sent now, e.g. no signal. */
  blocked: string | null;
  onWait: () => void;
  onMove: () => void;
  /** Keeps the live wait where it is. */
  onKeep: () => void;
  onCancel: () => void;
  onOpenRoute: () => void;
  waitPending: boolean;
  cancelPending: boolean;
}

/**
 * The bar under an e-trike route: "I'm waiting here", which tells the
 * e-trike drivers where someone is waiting, or the live wait with Cancel. The
 * screen owns the requests; this only renders.
 *
 * A screen reader reads the words that change. Their area has the same key in
 * each state, so it stays the same one when the state changes; the minutes are
 * beside it, or each new minute would be read out.
 */
export function EtrikeWaitPanel({
  view,
  place,
  moving,
  blocked,
  onWait,
  onMove,
  onKeep,
  onCancel,
  onOpenRoute,
  waitPending,
  cancelPending,
}: EtrikeWaitPanelProps) {
  const busy = waitPending || cancelPending;
  const why = blocked != null && (
    <AppText variant="bodySm" tone="muted">
      {blocked}
    </AppText>
  );

  if (view.state === "other_route") {
    return (
      <View style={styles.bar}>
        <AppText variant="bodyStrong">{view.title}</AppText>
        {why}
        <Button title="Open that route" onPress={onOpenRoute} disabled={busy} />
        <Button
          title="Cancel that wait"
          variant="outline"
          onPress={onCancel}
          loading={cancelPending}
          disabled={blocked != null}
        />
      </View>
    );
  }

  if (view.state === "waiting" && moving) {
    return (
      <View style={styles.bar}>
        <View>
          <View key="words" accessibilityLiveRegion="polite" collapsable={false}>
            <AppText variant="bodyStrong">Move my wait here?</AppText>
            <AppText>{place}</AppText>
            <AppText variant="bodySm" tone="muted">
              Now: {view.text}
            </AppText>
          </View>
          <AppText variant="bodySm" tone="muted">
            {view.ends}
          </AppText>
        </View>
        {why}
        <Button title="Move my wait" onPress={onMove} loading={waitPending} disabled={blocked != null} />
        <Button title="Keep it where it is" variant="outline" onPress={onKeep} disabled={busy} />
      </View>
    );
  }

  if (view.state === "waiting") {
    return (
      <View style={styles.bar}>
        <View>
          <View key="words" accessibilityLiveRegion="polite" collapsable={false}>
            <AppText variant="bodyStrong">{view.title}</AppText>
            <AppText>{view.text}</AppText>
          </View>
          <AppText>{view.ends}</AppText>
        </View>
        {why}
        <Button
          title="Cancel"
          accessibilityHint="Ends your wait for an e-trike"
          variant="outline"
          onPress={onCancel}
          loading={cancelPending}
          disabled={blocked != null}
        />
      </View>
    );
  }

  const end = view.text != null && <AppText variant="bodyStrong">{view.text}</AppText>;
  // The page announces how a wait ended by itself: in the area it would be read twice.
  const announced = view.state !== "cancelled";
  return (
    <View style={styles.bar}>
      <View>
        {announced && end}
        <View key="words" accessibilityLiveRegion="polite" collapsable={false}>
          {!announced && end}
          <AppText>{place ?? "Choose your stop first."}</AppText>
        </View>
      </View>
      {why}
      <Button
        title="I'm waiting here"
        size="lg"
        onPress={onWait}
        loading={waitPending}
        disabled={!view.canStartWait || place == null || blocked != null}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { gap: spacing.xs },
});
