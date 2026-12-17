import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  View,
  type AccessibilityActionEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import Svg, { Circle } from "react-native-svg";
import * as Haptics from "expo-haptics";
import { useSos } from "@/contexts/SosContext";
import {
  HOLD_IDLE,
  SOS_A11Y_CONFIRM_BODY,
  SOS_A11Y_CONFIRM_SEND,
  SOS_A11Y_CONFIRM_TITLE,
  SOS_A11Y_HINT,
  SOS_BUTTON_LABEL,
  SOS_RELEASED_EARLY,
  holdJustFired,
  holdProgress,
  holdReducer,
  holdSecondsLeft,
  type HoldEvent,
  type HoldState,
} from "@/lib/sos-core";

const SOS_RED = "#c81e1e";
const FRAME_MS = 50;

const SIZES = {
  /** Headers and bars: 52 pt, above the 44 pt minimum. */
  compact: { box: 52, stroke: 4, font: 15 },
  /** The SOS layer's own hold button. */
  large: { box: 168, stroke: 10, font: 34 },
} as const;

/**
 * The red SOS button (Part 17). Press and hold for 3 seconds, with a
 * progress ring and a haptic tick each second; letting go early cancels.
 * One hold sends one SOS (single flight, lib/sos-core holdReducer). While an
 * SOS is already open a tap just opens the SOS screen.
 *
 * Never hidden or disabled by a gate, the shift or the pre-shift check (C16).
 */
export function SosButton({
  size = "compact",
  style,
}: {
  size?: keyof typeof SIZES;
  style?: StyleProp<ViewStyle>;
}) {
  const sos = useSos();
  const dims = SIZES[size];
  const holdRef = useRef<HoldState>(HOLD_IDLE);
  const [hold, setHold] = useState<HoldState>(HOLD_IDLE);
  const [now, setNow] = useState(0);
  const lastSecond = useRef(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopTimer = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };
  useEffect(() => stopTimer, []);

  const dispatch = useCallback(
    (event: HoldEvent) => {
      const prev = holdRef.current;
      const next = holdReducer(prev, event);
      holdRef.current = next;
      setHold(next);
      setNow(event.now);
      if (next.kind === "holding") {
        const left = holdSecondsLeft(next, event.now);
        if (left !== lastSecond.current) {
          lastSecond.current = left;
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => undefined);
        }
      }
      if (holdJustFired(prev, next)) {
        stopTimer();
        void sos.trigger();
      }
      if (prev.kind === "holding" && next.kind === "idle") {
        stopTimer();
        AccessibilityInfo.announceForAccessibility(SOS_RELEASED_EARLY);
      }
    },
    [sos],
  );

  const onPressIn = () => {
    if (sos.active) return;
    lastSecond.current = 0;
    dispatch({ type: "press_in", now: Date.now() });
    stopTimer();
    timer.current = setInterval(() => dispatch({ type: "tick", now: Date.now() }), FRAME_MS);
  };
  const onPressOut = () => {
    if (sos.active && holdRef.current.kind === "idle") return;
    // Releasing after the SOS fired returns to idle, ready for a later SOS
    // once this one closes.
    dispatch({ type: "release", now: Date.now() });
  };
  const onPress = () => {
    // Open SOS: a plain tap shows its screen. No SOS: a tap does nothing
    // but the release hint (pocket taps can't send).
    if (sos.active) sos.open();
  };
  // Review M4: a screen reader's double-tap has no duration, so it runs the
  // "activate" action instead, which asks first. Still two deliberate
  // steps (Part 17: pocket taps can't send), and only reachable by a
  // screen reader.
  const onAccessibilityAction = (event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName !== "activate") return;
    if (sos.active) {
      sos.open();
      return;
    }
    Alert.alert(SOS_A11Y_CONFIRM_TITLE, SOS_A11Y_CONFIRM_BODY, [
      { text: "Cancel", style: "cancel" },
      { text: SOS_A11Y_CONFIRM_SEND, style: "destructive", onPress: () => void sos.trigger() },
    ]);
  };

  const progress = sos.active ? 1 : holdProgress(hold, now);
  const r = (dims.box - dims.stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const left = holdSecondsLeft(hold, now);
  const label = sos.active
    ? SOS_BUTTON_LABEL
    : hold.kind === "holding" && size === "large"
      ? String(left)
      : SOS_BUTTON_LABEL;

  return (
    <Pressable
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      onPress={onPress}
      delayLongPress={60_000}
      accessibilityRole="button"
      accessibilityLabel={sos.active ? "SOS active. Open the SOS screen" : "SOS emergency alert"}
      accessibilityHint={sos.active ? undefined : SOS_A11Y_HINT}
      accessibilityActions={[{ name: "activate" }]}
      onAccessibilityAction={onAccessibilityAction}
      accessibilityState={{ busy: hold.kind === "holding" }}
      hitSlop={6}
      style={[{ width: dims.box, height: dims.box }, style]}
    >
      <View style={[styles.fill, { borderRadius: dims.box / 2, backgroundColor: SOS_RED }]} />
      <Svg width={dims.box} height={dims.box} style={StyleSheet.absoluteFill} pointerEvents="none">
        <Circle
          cx={dims.box / 2}
          cy={dims.box / 2}
          r={r}
          stroke="rgba(255,255,255,0.35)"
          strokeWidth={dims.stroke}
          fill="none"
        />
        {progress > 0 && (
          <Circle
            cx={dims.box / 2}
            cy={dims.box / 2}
            r={r}
            stroke="#ffffff"
            strokeWidth={dims.stroke}
            fill="none"
            strokeDasharray={`${circumference} ${circumference}`}
            strokeDashoffset={circumference * (1 - progress)}
            strokeLinecap="round"
            transform={`rotate(-90 ${dims.box / 2} ${dims.box / 2})`}
          />
        )}
      </Svg>
      <View style={styles.center} pointerEvents="none">
        <Text style={[styles.label, { fontSize: dims.font }]} allowFontScaling={false}>
          {label}
        </Text>
        {size === "large" && !sos.active && (
          <Text style={styles.sub} allowFontScaling={false}>
            {hold.kind === "holding" ? "Keep holding" : "Hold 3 s"}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { ...StyleSheet.absoluteFillObject },
  center: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center" },
  label: { color: "#ffffff", fontFamily: "Inter_700Bold", letterSpacing: 1 },
  sub: { color: "#ffffff", fontFamily: "Inter_600SemiBold", fontSize: 14, marginTop: 4 },
});
