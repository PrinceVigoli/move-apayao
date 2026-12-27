import React, { useEffect, useState } from "react";
import { StyleSheet, Text, TextInput } from "react-native";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { font, radius, space, typography } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { clearsTypedCode, type StartRefusal } from "@/lib/old-server";

interface PickupCodeSheetProps {
  visible: boolean;
  /** Another page is in front: the sheet waits, and keeps what was typed. */
  hidden: boolean;
  /** The code is being sent. */
  busy: boolean;
  /** The last answer (lib/old-server.ts startRefusal), a new object each time; null before the first. */
  refusal: StartRefusal | null;
  /** What to show for it: its own message, or the usual words for no signal. */
  error: string | null;
  onSubmit: (code: string) => void;
  onClose: () => void;
}

/**
 * Only on a server that is not updated yet: it still wants the passenger's
 * 4-digit code before a trip can start. The updated server never asks, and
 * then this sheet never opens (lib/old-server.ts).
 */
export function PickupCodeSheet({
  visible,
  hidden,
  busy,
  refusal,
  error,
  onSubmit,
  onClose,
}: PickupCodeSheetProps) {
  const colors = useColors();
  const [code, setCode] = useState("");
  // Too many wrong codes: none can be sent now.
  const locked = refusal?.kind === "locked";
  // Empty each time it opens, and after a wrong code.
  useEffect(() => setCode(""), [visible]);
  useEffect(() => {
    if (clearsTypedCode(refusal)) setCode("");
  }, [refusal]);
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <BottomSheet
      visible={visible && !hidden}
      onRequestClose={close}
      title="Ask the passenger for the 4-digit code"
      subtitle="It is on the passenger's trip screen."
    >
      <TextInput
        value={code}
        onChangeText={(value) => setCode(value.replace(/\D/g, "").slice(0, 4))}
        keyboardType="number-pad"
        maxLength={4}
        autoFocus
        editable={!busy && !locked}
        placeholder="0000"
        placeholderTextColor={colors.mutedForeground}
        accessibilityLabel="Passenger's 4-digit code"
        style={[
          styles.input,
          { color: colors.foreground, borderColor: colors.borderStrong, backgroundColor: colors.background },
        ]}
      />
      {error ? (
        <Text accessibilityLiveRegion="polite" style={[styles.error, { color: colors.destructiveText }]}>
          {error}
        </Text>
      ) : null}
      <Button
        title="Start trip"
        size="lg"
        onPress={() => onSubmit(code)}
        loading={busy}
        disabled={code.length !== 4 || locked}
      />
      <Button title="Not yet" variant="ghost" onPress={close} disabled={busy} />
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  input: {
    borderWidth: 1.5,
    borderRadius: radius.md,
    minHeight: 60,
    paddingVertical: space.md,
    textAlign: "center",
    fontFamily: font.bold,
    fontSize: 28,
    letterSpacing: 8,
  },
  error: { ...typography.bodyStrong },
});
