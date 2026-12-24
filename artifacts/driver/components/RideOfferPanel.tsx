import React, { useState } from "react";
import { ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { DeclineTripBodyReason, Trip } from "@workspace/api-client-react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { radius, space, typography, withAlpha } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { cleanAddress } from "@/lib/clean-address";
import { DECLINE_OPTIONS, offerPaymentText, offerTiles } from "@/lib/offer-view";

interface RideOfferPanelProps {
  trip: Trip;
  secondsLeft: number;
  /** Only an offer read from the server this session can be accepted. */
  canAccept: boolean;
  accepting: boolean;
  declining: boolean;
  onAccept: () => void;
  onDecline: (reason: DeclineTripBodyReason) => void;
}

/**
 * A new ride request on the trip screen: where, how far, how much, and the
 * two answers. Accept stays in view above the phone's own bar; the rest
 * scrolls. The server decides when the offer ends, and the screen closes it.
 */
export function RideOfferPanel({
  trip,
  secondsLeft,
  canAccept,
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
  const keepRequest = () => {
    if (!declining) setDeclineOpen(false);
  };

  return (
    <View style={styles.panel}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>
            New ride request
          </Text>
          <OfferTimer secondsLeft={secondsLeft} />
        </View>

        <Card style={styles.places}>
          <Place
            icon="navigation"
            color={colors.primaryText}
            label="Pickup"
            value={cleanAddress(trip.pickupAddress, "Pickup point")}
          />
          <View style={[styles.divider, { backgroundColor: colors.border }]} />
          <Place
            icon="map-pin"
            color={colors.destructiveText}
            label="Drop-off"
            value={cleanAddress(trip.dropoffAddress, "Destination")}
          />
        </Card>

        {/* Side by side; under each other with large text, so no number breaks. */}
        <View
          accessible
          accessibilityLabel={tiles.a11y}
          style={[styles.tiles, fontScale > 1.15 && styles.tilesStacked]}
        >
          <Tile label="To pickup" value={tiles.toPickup} wraps />
          <Tile label="Trip" value={tiles.trip} />
          <Tile label="Fare" value={tiles.fare} />
        </View>

        <Text style={[styles.payment, { color: colors.foreground }]}>
          {offerPaymentText(trip.passengerCount)}
        </Text>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: insets.bottom + space.md }]}>
        <Button
          title="Accept ride"
          size="lg"
          onPress={onAccept}
          loading={accepting}
          // The server decides expiry (rule 9): enabled while the offer, read
          // this session, is still open. A late tap gets the "ended" message.
          disabled={!canAccept || declining}
        />
        <Button
          title="Decline"
          variant="ghost"
          onPress={() => setDeclineOpen(true)}
          disabled={accepting || declining}
        />
      </View>

      <BottomSheet
        visible={declineOpen && secondsLeft > 0}
        onRequestClose={keepRequest}
        onScrimPress={keepRequest}
        title="Why are you declining?"
        subtitle="The ride will be offered to another driver."
      >
        <OfferTimer secondsLeft={secondsLeft} />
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

/** Seconds left to answer; amber for the last 10. */
function OfferTimer({ secondsLeft }: { secondsLeft: number }) {
  const colors = useColors();
  const urgent = secondsLeft <= 10;
  const color = urgent ? colors.warning : colors.accent;
  return (
    <View
      style={[
        styles.timer,
        { borderColor: color, backgroundColor: urgent ? withAlpha(colors.warning, 0.14) : "transparent" },
      ]}
      accessible
      accessibilityLabel={`${secondsLeft} seconds left to respond`}
    >
      <Text style={[styles.timerText, { color }]}>{secondsLeft}</Text>
      <Text style={[styles.timerUnit, { color: colors.mutedForeground }]}>sec</Text>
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

/** `wraps`: the one that may use two lines ("about 12.3 km"), so the others keep theirs. */
function Tile({ label, value, wraps = false }: { label: string; value: string; wraps?: boolean }) {
  const colors = useColors();
  return (
    <View
      style={[
        styles.tile,
        { flexShrink: wraps ? 1 : 0, backgroundColor: colors.muted, borderColor: colors.border },
      ]}
    >
      <Text style={[styles.label, { color: colors.mutedForeground }]}>{label}</Text>
      <Text style={[styles.tileValue, { color: colors.foreground }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  // Shrinks inside the trip screen's sheet, which limits the height.
  panel: { flexShrink: 1 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { padding: space.xl, paddingBottom: space.md, gap: space.md },
  header: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: space.md,
  },
  title: { ...typography.title, flexShrink: 1 },
  timer: {
    minWidth: 64,
    minHeight: 64,
    borderRadius: 32,
    borderWidth: 4,
    paddingHorizontal: space.xs,
    alignSelf: "center",
    alignItems: "center",
    justifyContent: "center",
  },
  timerText: { ...typography.value, lineHeight: 26 },
  timerUnit: { ...typography.overline, fontSize: 12, lineHeight: 14, letterSpacing: 0.4 },
  places: { gap: space.md },
  place: { flexDirection: "row", alignItems: "center", gap: space.md },
  placeText: { flex: 1, gap: 2 },
  placeValue: { ...typography.bodyStrong },
  divider: { height: 1, marginLeft: 32 },
  tiles: { flexDirection: "row", gap: space.sm },
  tilesStacked: { flexDirection: "column" },
  tile: {
    flexGrow: 1,
    flexBasis: "auto",
    borderRadius: radius.md,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: space.md,
    gap: space.xs,
  },
  label: { ...typography.overline },
  tileValue: { ...typography.h2 },
  payment: { ...typography.bodyStrong, textAlign: "center" },
  footer: { paddingHorizontal: space.xl, paddingTop: space.sm, gap: space.sm },
});
