import React, { useEffect, useRef } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import * as Haptics from "expo-haptics";
import { OnlineButton } from "@/components/home/OnlineButton";
import { Button } from "@/components/ui/Button";
import { radius, space, typography } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { acceptsTouch, type EjeepBar, type EjeepMainAction } from "@/lib/ejeep-home";
import type { RunTap } from "@/lib/run-taps-core";
import { UndoBar } from "./UndoBar";

interface EjeepBottomBarProps {
  bar: EjeepBar;
  /** Changes when other buttons take the place of these. */
  shownKey: string;
  undo: { tap: RunTap; count: number } | null;
  onBoard: number | null;
  onUndo: () => void;
  onHop: (kind: "on" | "off") => void;
  onMain: (action: EjeepMainAction) => void;
  /** The main button's request is on its way. */
  busy: boolean;
  duty: { busy: boolean; startDisabled: boolean; note: string };
}

/**
 * The bottom of the e-jeep home. What can come and go is on top, so the hop
 * buttons and the main button never move under a finger.
 */
export function EjeepBottomBar({ bar, shownKey, undo, onBoard, onUndo, onHop, onMain, busy, duty }: EjeepBottomBarProps) {
  const colors = useColors();
  const shownAt = useRef(0);
  useEffect(() => {
    shownAt.current = performance.now();
  }, [shownKey]);
  const press = (action: () => void) => () => {
    if (acceptsTouch(shownAt.current, performance.now())) action();
  };

  const { main, hops } = bar;
  const isDuty = main?.action === "start_duty" || main?.action === "end_duty";
  const ground = { backgroundColor: colors.background };
  const line = hops?.note ?? bar.hint;
  return (
    <View style={styles.bar}>
      {line && (
        <View style={[styles.hint, ground]}>
          <Text style={[styles.hintText, { color: colors.foreground }]}>{line}</Text>
        </View>
      )}
      <UndoBar undo={undo} onBoard={onBoard} onUndo={onUndo} />
      {hops && (
        <View style={styles.hops}>
          <HopButton
            title="− 1 got off"
            a11y="1 got off"
            disabled={hops.offDisabled}
            onPress={press(() => onHop("off"))}
          />
          <HopButton
            title={hops.onTitle}
            a11y={hops.onDisabled ? "Full" : "1 hopped on"}
            filled
            disabled={hops.onDisabled}
            onPress={press(() => onHop("on"))}
          />
        </View>
      )}
      {main && isDuty && (
        <OnlineButton
          kind={main.action === "end_duty" ? "on" : "go"}
          title={main.title}
          subtitle={duty.busy ? "One moment…" : main.action === "start_duty" ? duty.note : undefined}
          busy={duty.busy}
          disabled={main.action === "start_duty" && duty.startDisabled}
          onPress={press(() => onMain(main.action))}
          a11yLabel={main.action === "start_duty" ? `On duty. ${duty.note}` : "On duty"}
        />
      )}
      {main && !isDuty && (
        <View style={[styles.main, ground]}>
          <Button
            title={main.title}
            size={main.slim ? "md" : "lg"}
            variant={main.highlighted ? "default" : "secondary"}
            wrap
            loading={busy}
            disabled={main.disabled}
            onPress={press(() => onMain(main.action))}
          />
        </View>
      )}
      {bar.duty && (
        <View style={[styles.main, ground]}>
          <Button
            title={bar.duty === "end_duty" ? "End duty" : "Start duty"}
            variant="outline"
            wrap
            loading={duty.busy}
            disabled={bar.duty === "start_duty" && duty.startDisabled}
            onPress={press(() => bar.duty && onMain(bar.duty))}
          />
        </View>
      )}
    </View>
  );
}

function HopButton({
  title,
  a11y,
  filled = false,
  disabled,
  onPress,
}: {
  title: string;
  a11y: string;
  filled?: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  const background = disabled ? colors.muted : filled ? colors.accent : colors.card;
  const text = disabled ? colors.mutedForeground : filled ? colors.accentForeground : colors.foreground;
  return (
    <Pressable
      onPress={() => {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        onPress();
      }}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.hop,
        {
          backgroundColor: background,
          borderColor: disabled ? colors.border : filled ? colors.accent : colors.borderStrong,
          transform: [{ scale: pressed ? 0.98 : 1 }],
        },
      ]}
    >
      <Text style={[styles.hopText, { color: text }]}>{title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: { gap: space.sm },
  hint: { alignSelf: "flex-start", borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: space.xs },
  hintText: { ...typography.label },
  hops: { flexDirection: "row", gap: space.sm },
  hop: {
    flex: 1,
    minHeight: 64,
    borderRadius: radius.lg,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space.sm,
    paddingVertical: space.sm,
    elevation: 5,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
  },
  hopText: { ...typography.h3, textAlign: "center" },
  main: { borderRadius: radius.lg },
});
