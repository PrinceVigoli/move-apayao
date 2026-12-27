import React, { useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import {
  directionShort,
  formatManilaDay,
  formatManilaTime,
  manilaDatePlus,
  type FixedLoopReservation,
  type FixedLoopRun,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ChoiceChip, ChoiceGroup } from "@/components/ui/ChoiceChip";
import { Notice } from "@/components/ui/Notice";
import { SkeletonList, StateView } from "@/components/ui/StateView";
import { StatusPill, type StatusTone } from "@/components/ui/StatusPill";
import { font, minTarget, radius, space, typography } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { useTouchGuard } from "@/hooks/useTouchGuard";
import { APP_VARIANT } from "@/lib/app-variant";
import { reservationCancelNote } from "@/lib/cancel-reasons";
import { isOver, placesOf, tripName, type PassengerAction, type PassengerRow, type sheetPassengers } from "@/lib/ejeep-home";
import type { DataView } from "@/lib/lgu-signal";
import { NO_SIGNAL_BANNER } from "@/lib/offline-errors";
import { END_DUTY_BLOCKED, shiftWords } from "@/lib/shift-words";
import { statusLabel } from "@/lib/status-label";

const WORDS = shiftWords(APP_VARIANT);
const ACTION_TITLE: Record<PassengerAction, string> = { board: "Hopped on", no_show: "Not here", off: "Got off" };
const STATE_TONE: Record<FixedLoopReservation["status"], StatusTone> = {
  confirmed: "neutral",
  boarded: "success",
  completed: "neutral",
  no_show: "warning",
  cancelled: "danger",
};

type Row = PassengerRow<FixedLoopReservation>;

interface EjeepSheetProps {
  /** Why the last step was refused, or taps that were not saved. */
  notice: React.ReactNode;
  /** The same for "End this trip" and "Cancel this trip", next to those buttons. */
  endNotice: React.ReactNode;
  run: FixedLoopRun | null;
  passengers: ReturnType<typeof sheetPassengers<FixedLoopReservation>>;
  /** The trip's passenger list. */
  manifestView: DataView;
  manifestFailed: boolean;
  onRetryManifest: () => void;
  onPassenger: (booking: FixedLoopReservation, action: PassengerAction) => void;
  onUndo: () => void;
  today: string;
  day: string;
  onDay: (day: string) => void;
  /** The trips of `day`; undefined until known. */
  trips: readonly FixedLoopRun[] | undefined;
  tripsView: DataView;
  onRetryTrips: () => void;
  onTrip: (id: number) => void;
  canEnd: boolean;
  onEnd: () => void;
  onCancel: () => void;
  /** A step of the trip is being sent. */
  busy: boolean;
  /** null: off duty. */
  duty: { busy: boolean; locked: boolean; onEnd: () => void } | null;
}

/** "Trip details": every passenger of the trip, the other trips, and what ends a trip or the duty. */
export function EjeepSheet({
  notice,
  endNotice,
  run,
  passengers,
  manifestView,
  manifestFailed,
  onRetryManifest,
  onPassenger,
  onUndo,
  today,
  day,
  onDay,
  trips,
  tripsView,
  onRetryTrips,
  onTrip,
  canEnd,
  onEnd,
  onCancel,
  busy,
  duty,
}: EjeepSheetProps) {
  const colors = useColors();
  const [doneOpen, setDoneOpen] = useState(false);
  const { groups, done } = passengers;
  // Rows move when one is answered: a double tap must not answer for the next passenger.
  const press = useTouchGuard(
    [...groups.flatMap((group) => group.rows), ...done]
      .map((row) => [row.booking.id, row.undo && "undo", ...row.actions].join(" "))
      .join(),
  );
  const passengerRow = (row: Row) => (
    <PassengerCard
      key={row.booking.id}
      row={row}
      press={press}
      onAction={(action) => onPassenger(row.booking, action)}
      onUndo={onUndo}
    />
  );

  return (
    <View style={styles.sheet}>
      {notice}
      {run && (
        <View style={styles.titleRow}>
          <Text style={[styles.tripName, { color: colors.foreground }]}>{tripName(run)}</Text>
          <StatusPill status={run.status} />
        </View>
      )}
      {run && manifestView === "no_signal" && (
        <Card padding={0}>
          <StateView
            kind="offline"
            title="No signal"
            body="This trip will load when it's back."
            style={styles.cardState}
          />
        </Card>
      )}
      {run && manifestView === "saved" && !manifestFailed && (
        <Notice tone="warning" icon="wifi-off">
          {NO_SIGNAL_BANNER}
        </Notice>
      )}
      {run && manifestFailed && manifestView !== "no_signal" && (
        <Card padding={0}>
          <StateView
            kind="error"
            announce={false}
            title="Couldn't load this trip."
            body={manifestView === "saved" ? "Check your signal and try again." : "Please try again."}
            action={{ title: "Try again", onPress: onRetryManifest }}
            style={styles.cardState}
          />
        </Card>
      )}
      {run && manifestView === "loading" && (
        <View accessible accessibilityLabel="Loading this trip">
          <SkeletonList rows={2} rowHeight={120} />
        </View>
      )}

      {groups.map((group) => (
        <View key={group.key} style={styles.group}>
          <SectionTitle>{group.title}</SectionTitle>
          {group.rows.map(passengerRow)}
        </View>
      ))}
      {run && (manifestView === "fresh" || manifestView === "saved") && groups.length === 0 && (
        <Text style={[styles.body, { color: colors.mutedForeground }]}>
          {done.length === 0 ? "No one has booked this trip." : "No more booked passengers on this trip."}
        </Text>
      )}
      {done.length > 0 && (
        <View style={styles.group}>
          <Pressable
            onPress={() => setDoneOpen(!doneOpen)}
            accessibilityRole="button"
            accessibilityLabel={`Done (${done.length})`}
            accessibilityState={{ expanded: doneOpen }}
            style={styles.doneHead}
          >
            <Text style={[styles.sectionTitle, { color: colors.foreground }]}>Done ({done.length})</Text>
            <Feather name={doneOpen ? "chevron-up" : "chevron-down"} size={24} color={colors.primaryText} />
          </Pressable>
          {doneOpen && done.map(passengerRow)}
        </View>
      )}

      <View style={styles.group}>
        <SectionTitle>Trips</SectionTitle>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          <ChoiceGroup label="Day" style={styles.noWrap}>
            {Array.from({ length: 7 }, (_, i) => manilaDatePlus(today, i)).map((item) => (
              <ChoiceChip
                key={item}
                label={item === today ? "Today" : formatManilaDay(item)}
                selected={item === day}
                onPress={() => onDay(item)}
              />
            ))}
          </ChoiceGroup>
        </ScrollView>
        {trips && trips.length > 0 ? (
          <TripChips key={day} trips={trips} selectedId={run?.id ?? null} onTrip={onTrip} />
        ) : tripsView === "loading" ? (
          <View accessible accessibilityLabel="Loading trips">
            <SkeletonList rows={1} rowHeight={110} />
          </View>
        ) : tripsView === "error" ? (
          <Card padding={0}>
            <StateView
              kind="error"
              announce={false}
              title="Couldn't load the trips."
              body="Please try again."
              action={{ title: "Try again", onPress: onRetryTrips }}
              style={styles.cardState}
            />
          </Card>
        ) : tripsView === "fresh" ? (
          <Card padding={0}>
            <StateView
              kind="empty"
              icon="calendar"
              title="No trips on this day."
              body="Pick another day above."
              style={styles.cardState}
            />
          </Card>
        ) : (
          <Card padding={0}>
            <StateView
              kind="offline"
              title="No signal"
              body="Trips for this day will load when it's back."
              style={styles.cardState}
            />
          </Card>
        )}
      </View>

      <View style={styles.group}>
        {endNotice}
        {canEnd && (
          <Button title="End this trip" variant="destructiveOutline" size="lg" wrap loading={busy} onPress={onEnd} />
        )}
        {run && !isOver(run.status) && (
          <Button title="Cancel this trip" variant="destructiveOutline" size="lg" wrap disabled={busy} onPress={onCancel} />
        )}
        {duty && (
          <Button
            title={WORDS.end}
            variant="outline"
            size="lg"
            wrap
            onPress={duty.onEnd}
            loading={duty.busy}
            disabled={busy || duty.locked}
          />
        )}
        {duty?.locked && (
          // Says why "End duty" is disabled (same rule as Trike Home).
          <Notice tone="info" icon="lock" announce={false}>
            {END_DUTY_BLOCKED}
          </Notice>
        )}
      </View>
    </View>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  const colors = useColors();
  return (
    <Text accessibilityRole="header" style={[styles.sectionTitle, { color: colors.foreground }]}>
      {children}
    </Text>
  );
}

function PassengerCard({
  row,
  press,
  onAction,
  onUndo,
}: {
  row: Row;
  press: (action: () => void) => () => void;
  onAction: (action: PassengerAction) => void;
  onUndo: () => void;
}) {
  const colors = useColors();
  const cancelNote = reservationCancelNote(row.booking);
  return (
    <Card style={styles.passenger}>
      <View style={styles.titleRow}>
        <Text style={[styles.name, { color: colors.foreground }]}>{row.name}</Text>
        <StatusPill label={row.state} tone={STATE_TONE[row.booking.status]} />
      </View>
      <Text style={[styles.place, { color: colors.foreground }]}>{row.place}</Text>
      <Text style={[styles.body, { color: colors.mutedForeground }]}>
        {[row.seats, row.booking.reference].filter(Boolean).join(" · ")}
      </Text>
      {/* Part 23: the passenger's optional reason, for information only. */}
      {!!cancelNote && <Text style={[styles.body, { color: colors.mutedForeground }]}>{cancelNote}</Text>}
      {(row.actions.length > 0 || row.undo) && (
        <View style={styles.actions}>
          {row.undo ? (
            <Button
              title="Undo"
              variant="outline"
              size="lg"
              accessibilityLabel={`Undo: ${row.name}, ${row.state}`}
              onPress={press(onUndo)}
              style={styles.action}
            />
          ) : (
            // Undo's place, so "Got off" stays under the finger for the next person of this booking.
            row.actions.includes("off") && placesOf(row.booking) > 1 && <View style={styles.action} />
          )}
          {row.actions.map((action) => (
            <Button
              key={action}
              title={ACTION_TITLE[action]}
              variant={action === "board" ? "default" : "outline"}
              size="lg"
              wrap
              accessibilityLabel={`${ACTION_TITLE[action]}: ${row.name}`}
              onPress={press(() => {
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                onAction(action);
              })}
              style={styles.action}
            />
          ))}
        </View>
      )}
    </Card>
  );
}

/** The day's trips, starting at the selected one. */
function TripChips({
  trips,
  selectedId,
  onTrip,
}: {
  trips: readonly FixedLoopRun[];
  selectedId: number | null;
  onTrip: (id: number) => void;
}) {
  const colors = useColors();
  const list = useRef<ScrollView>(null);
  const selectedX = useRef(0);
  const showSelected = () => list.current?.scrollTo({ x: Math.max(0, selectedX.current - space.lg), animated: false });
  return (
    <ScrollView
      ref={list}
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.chips}
      onContentSizeChange={showSelected}
    >
      {trips.map((item) => {
        const selected = item.id === selectedId;
        const route = directionShort(item.direction);
        return (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            accessibilityLabel={`${formatManilaTime(item.departureAt)}, ${route}, ${statusLabel(item.status)}`}
            onLayout={(e) => {
              if (!selected) return;
              selectedX.current = e.nativeEvent.layout.x;
              showSelected();
            }}
            onPress={() => onTrip(item.id)}
            style={({ pressed }) => [
              styles.tripChip,
              {
                borderColor: selected ? colors.accent : colors.border,
                borderWidth: selected ? 2 : 1,
                backgroundColor: pressed ? colors.muted : colors.card,
              },
            ]}
          >
            <Text style={[styles.tripTime, { color: colors.foreground }]}>{formatManilaTime(item.departureAt)}</Text>
            <Text style={[styles.tripRoute, { color: colors.foreground }]}>{route}</Text>
            <StatusPill status={item.status} />
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  sheet: { gap: space.xl },
  group: { gap: space.md },
  titleRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: space.sm },
  tripName: { ...typography.h2, flexShrink: 1 },
  sectionTitle: { ...typography.section, flexShrink: 1 },
  cardState: { paddingVertical: space.xl },
  body: { ...typography.bodySm },
  passenger: { gap: space.sm },
  name: { ...typography.h3, flexShrink: 1 },
  place: { ...typography.body },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space.sm, marginTop: space.xs },
  action: { flexGrow: 1, flexBasis: 130 },
  doneHead: { minHeight: minTarget, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm },
  chips: { gap: space.sm, paddingBottom: space.xs },
  noWrap: { flexWrap: "nowrap" },
  tripChip: { padding: space.lg, borderRadius: radius.lg, minWidth: 160, gap: space.sm },
  tripTime: { ...typography.h3, fontFamily: font.bold },
  tripRoute: { ...typography.bodySm, fontFamily: font.medium },
});
