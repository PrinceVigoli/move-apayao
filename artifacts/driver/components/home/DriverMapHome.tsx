import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Animated,
  BackHandler,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import { useFocusEffect } from "expo-router";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MapStatusBar } from "@/components/MapStatusBar";
import { SosButton } from "@/components/SosButton";
import { Button } from "@/components/ui/Button";
import { minTarget, radius, space, typography, withAlpha } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import {
  HOME_GAP,
  HOME_TOP_BAR_HEIGHT,
  homeBottomMaxHeight,
  homeBottomOffset,
  homeMapPadding,
  homeTopOffset,
  settleDetails,
  sheetProgress,
  stripButtonBeside,
  type HomeMapPadding,
} from "@/lib/home-layout";
import { driverTabBarHeight } from "@/lib/tab-bar";

export interface HomeStrip {
  key: string;
  label: string;
  /** A word after the label, in amber: "Late". */
  warning?: string;
  value: string;
  onPress?: () => void;
  /** A button on the card. A tap beside it is still `onPress`. */
  action?: { title: string; onPress: () => void; loading?: boolean; accessibilityHint?: string };
}

interface DriverMapHomeProps {
  /** The full-screen map. `padding` is what the top bar and the buttons cover: pass it to the map. */
  map: (padding: HomeMapPadding) => React.ReactNode;
  /** Empty until the name is known: a person icon shows. */
  avatarInitials: string;
  onAvatar: () => void;
  avatarA11y: string;
  pill: {
    dot: "on" | "off";
    text: string;
    a11y: string;
    onPress: () => void;
    /** "warning" for "No signal · …". */
    tone?: "normal" | "warning";
  };
  /** Under the top bar. Show at most one. */
  notices?: React.ReactNode;
  /** For a notice with a button that stays only for seconds: with large text it lies over the small cards, not under them. */
  noticesInFront?: boolean;
  /** Small cards above the buttons; at most two show. */
  strips?: HomeStrip[];
  /** The big button or switch. */
  primary: React.ReactNode;
  /** A smaller button beside it, e.g. "＋ Walk-up". */
  secondary?: React.ReactNode;
  /** Title of the pull-up sheet. */
  detailsTitle: string;
  details: React.ReactNode;
  /** Set both to open the sheet from elsewhere (the pill, a strip). */
  detailsOpen?: boolean;
  onDetailsOpenChange?: (open: boolean) => void;
  /** Takes the place of the strips and buttons (the booked passenger card), never of the top bar. */
  bottomOverride?: React.ReactNode;
}

/**
 * The driver's Home: the map fills the screen and everything else floats on
 * it. Used by all three modes (C-trike, e-jeep, e-trike).
 *
 * It places the SOS button itself; a screen inside it must not add another.
 * The details sheet is part of the page, not a separate window, so SOS and the
 * top bar stay in reach while it is open.
 */
export function DriverMapHome({
  map,
  avatarInitials,
  onAvatar,
  avatarA11y,
  pill,
  notices,
  noticesInFront = false,
  strips = [],
  primary,
  secondary,
  detailsTitle,
  details,
  detailsOpen,
  onDetailsOpenChange,
  bottomOverride,
}: DriverMapHomeProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();

  const [pageHeight, setPageHeight] = useState(window.height);
  const [topBarHeight, setTopBarHeight] = useState(HOME_TOP_BAR_HEIGHT);
  const [bottomHeight, setBottomHeight] = useState(0);
  const [bottomContent, setBottomContent] = useState(0);
  const bottomScroll = useRef<ScrollView>(null);

  const isWeb = Platform.OS === "web";
  const top = homeTopOffset(insets.top);
  const belowTopBar = top + topBarHeight + HOME_GAP;
  // The scroll area reaches HOME_GAP lower than the buttons: room for their shadow.
  const bottom = homeBottomOffset(insets.bottom, isWeb) - HOME_GAP;
  const bottomMaxHeight = homeBottomMaxHeight({ pageHeight, top: belowTopBar, bottom });
  const padding = homeMapPadding({ pageHeight, top: belowTopBar, bottom: bottom + bottomHeight });
  const sheetHeight = Math.max(0, pageHeight - belowTopBar);

  // The details sheet. `progress`: 0 closed, 1 open.
  const [ownOpen, setOwnOpen] = useState(false);
  const open = detailsOpen ?? ownOpen;
  const [sheetShown, setSheetShown] = useState(false);
  const progress = useRef(new Animated.Value(0)).current;
  const dragFrom = useRef(0);

  const slideTo = useCallback(
    (next: boolean) => {
      if (next) setSheetShown(true);
      Animated.timing(progress, { toValue: next ? 1 : 0, duration: 220, useNativeDriver: true }).start(
        ({ finished }) => {
          if (finished && !next) setSheetShown(false);
        },
      );
    },
    [progress],
  );
  useEffect(() => slideTo(open), [open, slideTo]);

  const setOpen = (next: boolean) => {
    // Let go where it started: slide back, nothing changed.
    if (next === open) return slideTo(next);
    setOwnOpen(next);
    onDetailsOpenChange?.(next);
  };

  // Back closes the sheet before it leaves the app. Not from another tab:
  // Home stays mounted there.
  const closeOnBack = useRef(() => {});
  useEffect(() => {
    closeOnBack.current = () => setOpen(false);
  });
  useFocusEffect(
    useCallback(() => {
      if (!open) return;
      const back = BackHandler.addEventListener("hardwareBackPress", () => {
        closeOnBack.current();
        return true;
      });
      return () => back.remove();
    }, [open]),
  );

  // One per handle: a gesture belongs to a single view.
  const dragHandle = () =>
    Gesture.Pan()
      .runOnJS(true)
      // A tap on the handle stays a tap.
      .activeOffsetY([-8, 8])
      .onStart(() => {
        dragFrom.current = open ? 1 : 0;
        progress.stopAnimation((at) => {
          dragFrom.current = at;
        });
        setSheetShown(true);
      })
      .onUpdate((e) => progress.setValue(sheetProgress(dragFrom.current, e.translationY, sheetHeight)))
      .onEnd((e) => setOpen(settleDetails(sheetProgress(dragFrom.current, e.translationY, sheetHeight), e.velocityY)));

  const warning = pill.tone === "warning";
  const on = pill.dot === "on";
  const pillColor = warning ? colors.warning : on ? colors.accent : colors.foreground;
  // Behind the open sheet: not for a screen reader either.
  const covered = open
    ? ({ accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" } as const)
    : undefined;
  const noticeLayer = notices ? (
    <View pointerEvents="box-none" style={[styles.notices, { top: belowTopBar }]} {...covered}>
      {notices}
    </View>
  ) : null;

  return (
    <View
      style={[styles.page, { backgroundColor: colors.background }]}
      onLayout={(e) => setPageHeight(e.nativeEvent.layout.height)}
    >
      <MapStatusBar />
      <View style={StyleSheet.absoluteFill} {...covered}>
        {map(padding)}
      </View>

      {!noticesInFront && noticeLayer}

      <View
        pointerEvents={open ? "none" : "box-none"}
        style={[styles.bottom, { bottom }]}
        onLayout={(e) => setBottomHeight(e.nativeEvent.layout.height)}
        {...covered}
      >
        {/* Scrolls only with text so large that the buttons need more room. */}
        <ScrollView
          key={bottomOverride ? "card" : "buttons"}
          ref={bottomScroll}
          pointerEvents="box-none"
          style={[styles.bottomScroll, { maxHeight: bottomMaxHeight }]}
          contentContainerStyle={styles.bottomContent}
          scrollEnabled={bottomContent > bottomMaxHeight}
          persistentScrollbar
          onContentSizeChange={(_, height) => {
            setBottomContent(height);
            // The main button is last: it is what the driver sees first.
            if (!bottomOverride) bottomScroll.current?.scrollToEnd({ animated: false });
          }}
        >
          {bottomOverride ?? (
            <>
              <GestureDetector gesture={dragHandle()}>
                <View collapsable={false} style={styles.closedHandleSlot}>
                  <Pressable
                    onPress={() => setOpen(true)}
                    accessibilityRole="button"
                    accessibilityLabel={`Details: ${detailsTitle}`}
                    accessibilityState={{ expanded: false }}
                    style={[styles.closedHandle, { backgroundColor: colors.card, borderColor: colors.borderStrong }]}
                  >
                    <Feather name="chevron-up" size={20} color={colors.primaryText} />
                    <Text style={[styles.closedHandleText, { color: colors.foreground }]}>Details</Text>
                  </Pressable>
                </View>
              </GestureDetector>
              {strips.length > 0 && (
                <View style={styles.row}>
                  {strips.slice(0, 2).map((strip) => (
                    <Strip key={strip.key} strip={strip} />
                  ))}
                </View>
              )}
              <View style={styles.row}>
                <View style={styles.primary}>{primary}</View>
                {secondary ? <View style={styles.secondary}>{secondary}</View> : null}
              </View>
            </>
          )}
        </ScrollView>
      </View>

      {noticesInFront && noticeLayer}

      {(sheetShown || open) && (
        <Animated.View
          style={[
            styles.sheet,
            {
              top: belowTopBar,
              backgroundColor: colors.background,
              borderColor: colors.border,
              transform: [
                { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [sheetHeight, 0] }) },
              ],
            },
          ]}
        >
          <GestureDetector gesture={dragHandle()}>
            <View collapsable={false}>
              <Pressable
                onPress={() => setOpen(false)}
                accessibilityRole="button"
                accessibilityLabel={`Close ${detailsTitle}`}
                accessibilityState={{ expanded: true }}
                style={styles.sheetHandle}
              >
                <View style={[styles.grabber, { backgroundColor: colors.borderStrong }]} />
                <View style={styles.sheetTitleRow}>
                  <Text style={[styles.sheetTitle, { color: colors.foreground }]}>{detailsTitle}</Text>
                  <Feather name="chevron-down" size={24} color={colors.primaryText} />
                </View>
              </Pressable>
            </View>
          </GestureDetector>
          <ScrollView
            style={styles.sheetScroll}
            contentContainerStyle={{
              paddingHorizontal: space.screenX,
              // The tab bar is drawn over the sheet's end.
              paddingBottom: driverTabBarHeight(insets.bottom, isWeb) + space.lg,
            }}
            keyboardShouldPersistTaps="handled"
          >
            {details}
          </ScrollView>
        </Animated.View>
      )}

      <View
        pointerEvents="box-none"
        style={[styles.topBar, { top }]}
        onLayout={(e) => setTopBarHeight(e.nativeEvent.layout.height)}
      >
        <Pressable
          onPress={onAvatar}
          accessibilityRole="button"
          accessibilityLabel={avatarA11y}
          style={[styles.avatar, { backgroundColor: colors.secondary, borderColor: colors.accent }]}
        >
          {avatarInitials ? (
            <Text maxFontSizeMultiplier={1.3} style={[styles.avatarText, { color: colors.accent }]}>
              {avatarInitials}
            </Text>
          ) : (
            <Feather name="user" size={22} color={colors.accent} />
          )}
        </Pressable>
        <View pointerEvents="box-none" style={styles.pillSlot}>
          <Pressable
            onPress={pill.onPress}
            accessibilityRole="button"
            accessibilityLabel={pill.a11y}
            style={({ pressed }) => [
              styles.pill,
              {
                backgroundColor: pressed ? colors.muted : withAlpha(colors.background, 0.94),
                borderColor: warning ? colors.warning : colors.border,
              },
            ]}
          >
            <View
              style={[styles.dot, { backgroundColor: warning || on ? pillColor : colors.mutedForeground }]}
            />
            <Text style={[styles.pillText, { color: pillColor }]}>{pill.text}</Text>
          </Pressable>
        </View>
        <SosButton />
      </View>
    </View>
  );
}

function Strip({ strip }: { strip: HomeStrip }) {
  const colors = useColors();
  const beside = stripButtonBeside(useWindowDimensions().fontScale);
  const { action } = strip;
  const words = (
    <>
      <Text style={[styles.stripLabel, { color: colors.mutedForeground }]}>
        {strip.label}
        {strip.warning && (
          <>
            {" · "}
            <Text style={{ color: colors.warning }}>{strip.warning}</Text>
          </>
        )}
      </Text>
      <Text style={[styles.stripValue, { color: colors.foreground }]}>{strip.value}</Text>
    </>
  );
  const card = (
    <Pressable
      onPress={strip.onPress}
      disabled={!strip.onPress}
      accessible
      accessibilityRole={strip.onPress ? "button" : "text"}
      accessibilityLabel={[strip.label, strip.warning, strip.value].filter(Boolean).join(", ")}
      style={({ pressed }) => [
        action ? styles.stripUnder : styles.strip,
        { backgroundColor: pressed ? colors.muted : colors.card, borderColor: colors.border },
      ]}
    >
      {action ? null : words}
    </Pressable>
  );
  if (!action) return card;
  // The button lies over the card, not in it: of two in each other a screen reader finds only the outer one.
  return (
    <View
      style={[
        styles.strip,
        beside ? styles.stripRow : styles.stripColumn,
        { backgroundColor: colors.card, borderColor: colors.border },
      ]}
    >
      {card}
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.stripWords, beside && styles.stripWordsBeside]}
      >
        {words}
      </View>
      <Button {...action} wrap style={styles.stripButton} />
    </View>
  );
}

const floating = {
  elevation: 5,
  shadowColor: "#000",
  shadowOpacity: 0.2,
  shadowRadius: 5,
  shadowOffset: { width: 0, height: 2 },
} as const;

const styles = StyleSheet.create({
  page: { flex: 1, overflow: "hidden" },
  topBar: {
    position: "absolute",
    left: space.md,
    right: space.md,
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
  },
  avatar: {
    width: minTarget,
    height: minTarget,
    borderRadius: minTarget / 2,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
    ...floating,
  },
  avatarText: { ...typography.h3 },
  // Takes the free width, so SOS always stays at the right edge.
  pillSlot: { flex: 1, alignItems: "flex-start" },
  pill: {
    minHeight: minTarget,
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.xs,
    borderRadius: minTarget / 2,
    borderWidth: 1,
    ...floating,
  },
  dot: { width: 10, height: 10, borderRadius: 5 },
  pillText: { ...typography.bodyStrong, flexShrink: 1 },
  notices: { position: "absolute", left: space.md, right: space.md },
  bottom: { position: "absolute", left: 0, right: 0 },
  bottomScroll: { flexGrow: 0 },
  // box-none: the map can be dragged beside the Details handle.
  bottomContent: {
    pointerEvents: "box-none",
    paddingHorizontal: space.md,
    paddingTop: space.sm,
    paddingBottom: HOME_GAP,
    gap: space.sm,
  },
  row: { flexDirection: "row", gap: space.sm },
  primary: { flex: 1 },
  secondary: { flexShrink: 0, maxWidth: "45%", justifyContent: "center" },
  strip: {
    flex: 1,
    minHeight: minTarget,
    borderRadius: radius.md,
    borderWidth: 1,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    gap: 2,
    ...floating,
  },
  stripRow: { flexDirection: "row", alignItems: "center", gap: space.md },
  stripColumn: { gap: space.sm },
  stripUnder: { ...StyleSheet.absoluteFillObject, borderRadius: radius.md },
  stripWords: { gap: 2 },
  stripWordsBeside: { flex: 1 },
  // As wide with the spinner as with "Join queue": the words beside it stay where they are.
  stripButton: { minWidth: 136 },
  stripLabel: { ...typography.overline },
  stripValue: { ...typography.h3 },
  closedHandleSlot: { alignSelf: "center" },
  closedHandle: {
    minHeight: minTarget,
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    paddingLeft: space.md,
    paddingRight: space.lg,
    borderRadius: radius.pill,
    borderWidth: 1,
    ...floating,
  },
  closedHandleText: { ...typography.label },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderWidth: 1,
    borderBottomWidth: 0,
    elevation: 12,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: -4 },
  },
  sheetHandle: { paddingTop: space.sm, paddingHorizontal: space.screenX, paddingBottom: space.sm },
  grabber: { alignSelf: "center", width: 40, height: 4, borderRadius: 2, marginBottom: space.sm },
  sheetTitleRow: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
  },
  sheetTitle: { ...typography.h2, flexShrink: 1 },
  sheetScroll: { flex: 1 },
});
