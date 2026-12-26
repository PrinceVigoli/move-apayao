import React, { useState } from "react";
import { ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Feather } from "@expo/vector-icons";
import Svg, { Circle } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { DeclineTripBodyReason, Trip } from "@workspace/api-client-react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { font, radius, space, typography, withAlpha } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { cleanAddress } from "@/lib/clean-address";
import { DECLINE_OPTIONS, offerPaymentText, offerTiles } from "@/lib/offer-view";
import { REQUEST_TEXT, REQUEST_TEXT_MAX, WIDE, requestSizes, tilesShareEvenly } from "@/lib/request-panel";
import { offerShare } from "@/lib/ride-request";

interface RideOfferPanelProps {
  trip: Trip;
  secondsLeft: number;
  /** The greatest height of this panel (lib/request-panel.ts). */
  limit: number;
  /** This request's page is the one in front. */
  inFront: boolean;
  /** Only an offer read from the server this session can be answered. */
  canAnswer: boolean;
  accepting: boolean;
  declining: boolean;
  onAccept: () => void;
  onDecline: (reason: DeclineTripBodyReason) => void;
}

/**
 * A new ride request on the trip screen: how much, how far, from where to
 * where, and the two answers. The seconds and the answers stay in view; the
 * rest scrolls when there is no room. The server decides when the offer ends,
 * and the screen closes it.
 */
export function RideOfferPanel({
  trip,
  secondsLeft,
  limit,
  inFront,
  canAnswer,
  accepting,
  declining,
  onAccept,
  onDecline,
}: RideOfferPanelProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const [declineOpen, setDeclineOpen] = useState(false);
  const [chosen, setChosen] = useState<DeclineTripBodyReason | null>(null);
  const tiles = offerTiles(trip);
  const share = offerShare(trip, secondsLeft);
  const sizes = requestSizes({ room: limit - insets.bottom, fontScale });
  const tile = { padding: sizes.tilePadding, even: tilesShareEvenly(tiles.toPickup, tiles.trip) };
  const keepRequest = () => {
    if (!declining) setDeclineOpen(false);
  };

  return (
    <View style={styles.panel}>
      <View style={[styles.header, { paddingTop: sizes.top }]}>
        <Text
          accessibilityRole="header"
          maxFontSizeMultiplier={REQUEST_TEXT_MAX.title}
          style={[styles.title, { color: colors.foreground }]}
        >
          New ride request
        </Text>
        <OfferTimer secondsLeft={secondsLeft} share={share} size={sizes.ring} />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.content, { gap: sizes.gap, paddingVertical: sizes.gap }]}
      >
        <View>
          <Text
            accessibilityLabel={tiles.fareA11y}
            maxFontSizeMultiplier={sizes.fareMax}
            style={[styles.fare, sizes.fare, { color: colors.accent }]}
          >
            {tiles.fare}
          </Text>
          <Text style={[styles.payment, { color: colors.foreground }]}>
            {offerPaymentText(trip.passengerCount)}
          </Text>
        </View>

        <View accessible accessibilityLabel={tiles.legsA11y} style={styles.tiles}>
          <Tile label="To pickup" value={tiles.toPickup} wraps {...tile} />
          <Tile label="Trip" value={tiles.trip} {...tile} />
        </View>

        <Card padding={sizes.placesPadding} style={{ gap: sizes.placesGap }}>
          <Place
            icon="user"
            color={colors.primaryText}
            label="Pickup"
            value={cleanAddress(trip.pickupAddress, "Pickup point")}
          />
          <Place
            icon="map-pin"
            color={colors.destructiveText}
            label="Drop-off"
            value={cleanAddress(trip.dropoffAddress, "Destination")}
          />
        </Card>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, space.sm) + sizes.bottom }]}>
        <Button
          title="Accept ride"
          size="lg"
          onPress={onAccept}
          loading={accepting}
          // The server decides expiry (rule 9): enabled while the offer, read
          // this session, is still open. A late tap gets the "ended" message.
          disabled={!canAnswer || declining}
        />
        <Button
          title="Decline"
          variant="ghost"
          size="sm"
          onPress={() => setDeclineOpen(true)}
          disabled={!canAnswer || accepting || declining}
          style={[styles.decline, { marginTop: sizes.declineGap }]}
        />
      </View>

      <BottomSheet
        visible={inFront && declineOpen && secondsLeft > 0}
        onRequestClose={keepRequest}
        onScrimPress={keepRequest}
        title="Why are you declining?"
        subtitle="The ride will be offered to another driver."
      >
        <OfferTimer secondsLeft={secondsLeft} share={share} size={WIDE.ring} />
        {DECLINE_OPTIONS.map(({ reason, label }) => (
          <Button
            key={reason}
            title={label}
            variant="outline"
            size="lg"
            onPress={() => {
              setChosen(reason);
              onDecline(reason);
            }}
            loading={declining && chosen === reason}
            disabled={declining}
          />
        ))}
        <Button title="Keep this request" size="lg" onPress={keepRequest} disabled={declining} />
      </BottomSheet>
    </View>
  );
}

const RING_LINE = 4;

/** Seconds left to answer, in a ring that gets shorter; amber for the last 10. */
function OfferTimer({ secondsLeft, share, size }: { secondsLeft: number; share: number; size: number }) {
  const colors = useColors();
  const urgent = secondsLeft <= 10;
  const color = urgent ? colors.warning : colors.accent;
  const middle = size / 2;
  const r = middle - RING_LINE / 2;
  const round = 2 * Math.PI * r;
  const ring = { cx: middle, cy: middle, r, strokeWidth: RING_LINE };
  return (
    <View
      style={[styles.timer, { width: size, height: size }]}
      accessible
      accessibilityLabel={`${secondsLeft} seconds left to respond`}
    >
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        <Circle {...ring} stroke={colors.border} fill={urgent ? withAlpha(colors.warning, 0.14) : "none"} />
        {/* At 0 the round ends of the line would still draw a dot. */}
        {share > 0 && (
          <Circle
            {...ring}
            stroke={color}
            fill="none"
            strokeLinecap="round"
            strokeDasharray={`${round} ${round}`}
            strokeDashoffset={round * (1 - share)}
            transform={`rotate(-90 ${middle} ${middle})`}
          />
        )}
      </Svg>
      <Text maxFontSizeMultiplier={REQUEST_TEXT_MAX.seconds} style={[styles.seconds, { color }]}>
        {secondsLeft}
      </Text>
    </View>
  );
}

function Place({
  icon,
  color,
  label,
  value,
}: {
  icon: React.ComponentProps<typeof Feather>["name"];
  color: string;
  label: string;
  value: string;
}) {
  const colors = useColors();
  return (
    <View style={styles.place}>
      <Feather name={icon} size={20} color={color} />
      <View style={styles.placeText}>
        <Text style={[styles.label, { color: colors.mutedForeground }]}>{label}</Text>
        <Text style={[styles.placeValue, { color: colors.foreground }]}>{value}</Text>
      </View>
    </View>
  );
}

/** `wraps`: the one that may use two lines ("about 12.3 km"), so the other keeps its one. */
function Tile({
  label,
  value,
  padding,
  even,
  wraps = false,
}: {
  label: string;
  value: string;
  padding: number;
  even: boolean;
  wraps?: boolean;
}) {
  const colors = useColors();
  return (
    <View
      style={[
        styles.tile,
        {
          flexBasis: even ? 0 : "auto",
          flexShrink: wraps ? 1 : 0,
          paddingVertical: padding,
          backgroundColor: colors.muted,
          borderColor: colors.border,
        },
      ]}
    >
      <Text maxFontSizeMultiplier={REQUEST_TEXT_MAX.tile} style={[styles.label, { color: colors.mutedForeground }]}>
        {label}
      </Text>
      <Text maxFontSizeMultiplier={REQUEST_TEXT_MAX.tile} style={[styles.distance, { color: colors.foreground }]}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  // Shrinks inside the trip screen's sheet, which limits the height.
  panel: { flexShrink: 1 },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: space.xl,
  },
  title: { ...typography.h2, ...REQUEST_TEXT.title, flexShrink: 1 },
  timer: { alignSelf: "center", alignItems: "center", justifyContent: "center" },
  seconds: { fontFamily: font.bold, fontSize: 18, lineHeight: 22, fontVariant: ["tabular-nums"] },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { paddingHorizontal: space.xl },
  fare: { fontFamily: font.bold, letterSpacing: -0.5 },
  payment: { ...typography.bodyStrong, ...REQUEST_TEXT.payment },
  tiles: { flexDirection: "row", gap: space.sm },
  tile: { flexGrow: 1, borderRadius: radius.md, borderWidth: 1, paddingHorizontal: 10 },
  label: { ...typography.overline, ...REQUEST_TEXT.label },
  distance: { ...typography.h2, ...REQUEST_TEXT.distance },
  place: { flexDirection: "row", alignItems: "center", gap: 10 },
  placeText: { flex: 1 },
  placeValue: { ...typography.bodyStrong, ...REQUEST_TEXT.place },
  footer: { paddingHorizontal: space.xl },
  // Not as wide as Accept: a thumb on its way there does not meet it.
  decline: { alignSelf: "center", minWidth: 160 },
});
