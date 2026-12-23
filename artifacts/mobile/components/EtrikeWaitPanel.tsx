import React from "react";
import { StyleSheet } from "react-native";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { spacing } from "@/constants/theme";
import type { EtrikeWaitView } from "@/lib/etrike-wait";

export interface EtrikeWaitPanelProps {
  /** The wait card's state and copy, from `etrikeWaitView`. */
  view: EtrikeWaitView;
  onWait: () => void;
  onCancel: () => void;
  waitPending: boolean;
  cancelPending: boolean;
  /** "I'm waiting" needs a chosen stop. */
  stopSelected: boolean;
}

/**
 * "I'm waiting" on an e-trike route: the wait's state line, the button that
 * tells e-trike drivers someone is waiting at the chosen stop, and Cancel
 * while a wait is live. The screen owns the requests; this only renders.
 */
export function EtrikeWaitPanel({
  view,
  onWait,
  onCancel,
  waitPending,
  cancelPending,
  stopSelected,
}: EtrikeWaitPanelProps) {
  return (
    <Card style={styles.card}>
      {view.text != null && <AppText variant="bodyStrong">{view.text}</AppText>}
      <Button
        title="I'm waiting"
        onPress={onWait}
        loading={waitPending}
        disabled={!view.canStartWait || !stopSelected}
      />
      {view.canCancel && (
        <Button title="Cancel" variant="outline" onPress={onCancel} loading={cancelPending} />
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.sm },
});
