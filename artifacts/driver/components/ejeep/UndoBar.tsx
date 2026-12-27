import React, { useEffect, useState } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from "react-native";
import { minTarget, radius, space, typography } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { useTouchGuard } from "@/hooks/useTouchGuard";
import { undoText } from "@/lib/ejeep-home";
import type { RunTap } from "@/lib/run-taps-core";

interface UndoBarProps {
  /** Changes when what is below it changes: then the bar moves. */
  shownKey: string;
  /** From useRunTaps; null once the 5 seconds are over or the tap is on its way. */
  undo: { tap: RunTap; count: number } | null;
  /** People on board now, read out with each tap; null: not known. */
  onBoard: number | null;
  onUndo: () => void;
}

/** "1 hopped on · Undo", for 5 seconds after a tap. Only "Undo" itself can be pressed: the hop buttons are right below. */
export function UndoBar({ shownKey, undo, onBoard, onUndo }: UndoBarProps) {
  const colors = useColors();
  // Each Undo takes back one tap and then offers the one before it, in the same place.
  const [undone, setUndone] = useState(0);
  const press = useTouchGuard(`${shownKey}|${undone}`);
  const tapId = undo?.tap.tapId;
  useEffect(() => {
    if (!undo) return;
    AccessibilityInfo.announceForAccessibility(`${undoText(undo)}.${onBoard === null ? "" : ` ${onBoard} on board.`}`);
    // Once for each tap.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tapId]);
  if (!undo) return null;
  return (
    <View style={[styles.bar, { backgroundColor: colors.foreground }]}>
      <Text style={[styles.text, { color: colors.background }]}>{undoText(undo)}</Text>
      <Pressable
        onPress={press(() => {
          setUndone(undone + 1);
          onUndo();
        })}
        accessibilityRole="button"
        accessibilityLabel={`Undo: ${undoText(undo)}`}
        style={({ pressed }) => [styles.undo, { backgroundColor: colors.background }, pressed && styles.pressed]}
      >
        <Text style={[styles.undoText, { color: colors.accent }]}>Undo</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    minHeight: minTarget,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    borderRadius: radius.md,
    paddingLeft: space.lg,
    overflow: "hidden",
    elevation: 5,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
  },
  text: { ...typography.bodyStrong, flex: 1, paddingVertical: space.xs },
  undo: {
    minHeight: minTarget,
    minWidth: 104,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space.lg,
  },
  undoText: { ...typography.h3 },
  pressed: { opacity: 0.8 },
});
