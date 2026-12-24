import React from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import * as Haptics from "expo-haptics";
import type { FixedLoopReservation, FixedLoopRun } from "@workspace/api-client-react";
import { Button } from "@/components/ui/Button";
import { radius, space, typography } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { useTouchGuard } from "@/hooks/useTouchGuard";
import { cardTitle, cardWhere, type BookedPlace } from "@/lib/booked-near";
import { placesOf, type PassengerAction } from "@/lib/ejeep-home";
import type { RunTap } from "@/lib/run-taps-core";
import { UndoBar } from "./UndoBar";

interface BookedPassengerCardProps {
  /** At least one. */
  shown: readonly BookedPlace<FixedLoopReservation>[];
  /** The trip's. */
  stops: FixedLoopRun["stops"];
  onAnswer: (booking: FixedLoopReservation, action: PassengerAction) => void;
  onLater: () => void;
  undo: { tap: RunTap; count: number } | null;
  onBoard: number | null;
  onUndo: () => void;
}

/** "Ana is here": in the place of the home buttons. DriverMapHome scrolls it when it is long. */
export function BookedPassengerCard({ shown, stops, onAnswer, onLater, undo, onBoard, onUndo }: BookedPassengerCardProps) {
  const colors = useColors();
  // It comes in the place of other buttons, and its rows move when one is answered.
  const shownKey = shown.map(({ booking, actions }) => [booking.id, ...actions].join(" ")).join();
  const press = useTouchGuard(shownKey);
  const answer = (booking: FixedLoopReservation, action: PassengerAction) =>
    press(() => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      onAnswer(booking, action);
    });
  const one = shown.length === 1 ? shown[0] : null;
  const later = (
    <Button
      title="Later"
      variant="outline"
      size="lg"
      accessibilityHint="Closes this card. You can answer in Details."
      onPress={press(onLater)}
      style={one ? styles.half : undefined}
    />
  );

  return (
    <View style={styles.column}>
      <UndoBar shownKey={shownKey} undo={undo} onBoard={onBoard} onUndo={onUndo} />
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.accent }]}>
        <View style={styles.head}>
          <Text accessibilityLiveRegion="polite" style={[styles.title, { color: colors.foreground }]}>
            {cardTitle(shown)}
          </Text>
          {/* Not under a long list, where it could be out of sight. */}
          {!one && later}
        </View>
        {one ? (
          <>
            <Text style={[styles.where, { color: colors.foreground }]}>{cardWhere(one.booking, stops)}</Text>
            <HoppedOn place={one} onPress={answer(one.booking, "board")} />
            <View style={styles.row}>
              <NotHere place={one} onPress={answer(one.booking, "no_show")} />
              {later}
            </View>
          </>
        ) : (
          shown.map((place) => (
            <View key={place.booking.id} style={[styles.passenger, { borderColor: colors.border }]}>
              <Text style={[styles.name, { color: colors.foreground }]}>
                {place.booking.passengerName || "Passenger"}
                {placesOf(place.booking) > 1 ? ` · ${placesOf(place.booking)} people` : ""}
              </Text>
              <Text style={[styles.where, { color: colors.foreground }]}>
                {cardWhere(place.booking, stops)}
                {place.isLive ? " · is here" : ""}
              </Text>
              <View style={styles.row}>
                <HoppedOn place={place} onPress={answer(place.booking, "board")} style={styles.half} />
                <NotHere place={place} onPress={answer(place.booking, "no_show")} />
              </View>
            </View>
          ))
        )}
      </View>
    </View>
  );
}

interface AnswerProps {
  place: BookedPlace<FixedLoopReservation>;
  onPress: () => void;
}

const spoken = ({ booking }: AnswerProps["place"]) => booking.passengerName || "Passenger";

function HoppedOn({ place, onPress, style }: AnswerProps & { style?: StyleProp<ViewStyle> }) {
  if (!place.actions.includes("board")) return null;
  return (
    <Button
      title="Hopped on"
      size="lg"
      accessibilityLabel={`Hopped on: ${spoken(place)}`}
      onPress={onPress}
      style={style}
    />
  );
}

/** Not before the trip leaves: until then they may still come. */
function NotHere({ place, onPress }: AnswerProps) {
  if (!place.actions.includes("no_show")) return null;
  return (
    <Button
      title="Not here"
      variant="secondary"
      size="lg"
      accessibilityLabel={`Not here: ${spoken(place)}`}
      onPress={onPress}
      style={styles.half}
    />
  );
}

const styles = StyleSheet.create({
  column: { gap: space.sm },
  card: {
    borderRadius: radius.lg,
    borderWidth: 2,
    padding: space.lg,
    gap: space.md,
    elevation: 6,
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
  head: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: space.sm },
  title: { ...typography.h2, flexShrink: 1 },
  where: { ...typography.body },
  row: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  /** Side by side in a `row` only: in a column it would be a height. */
  half: { flexGrow: 1, flexBasis: 120 },
  passenger: { gap: space.sm, borderTopWidth: 1, paddingTop: space.md },
  name: { ...typography.h3 },
});
