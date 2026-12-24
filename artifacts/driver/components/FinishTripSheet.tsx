import React from "react";
import { StyleSheet, Text } from "react-native";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { typography } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { collectCashText } from "@/lib/trip-stage";

export interface FinishTripSheetProps {
  visible: boolean;
  fareAmount: number | null;
  busy: boolean;
  /** Why it did not work (too far, too early, no signal). The sheet stays for another try. */
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}

/** The last step of a trip: take the cash, then finish. hooks/useFinishTrip.ts runs it. */
export function FinishTripSheet({ visible, fareAmount, busy, error, onConfirm, onClose }: FinishTripSheetProps) {
  const colors = useColors();
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <BottomSheet
      visible={visible}
      onRequestClose={close}
      title={collectCashText(fareAmount)}
      subtitle="Take the cash, then tap below."
    >
      {error ? (
        <Text accessibilityLiveRegion="polite" style={[styles.error, { color: colors.destructiveText }]}>
          {error}
        </Text>
      ) : null}
      <Button title="Cash received, finish trip" size="lg" wrap onPress={onConfirm} loading={busy} />
      <Button title="Not yet" variant="ghost" onPress={close} disabled={busy} />
    </BottomSheet>
  );
}

const styles = StyleSheet.create({ error: { ...typography.bodyStrong } });
