/**
 * The C-trike Home's terminal queue and walk-up trips, as pieces of the
 * map-first Home. What they do is in hooks/useTrikeTerminal.ts.
 */
import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, Pressable, TextInput, ActivityIndicator } from "react-native";
import { Feather } from "@expo/vector-icons";
import type { WalkUpTrip } from "@workspace/api-client-react";
import type { HomeStrip } from "@/components/home/DriverMapHome";
import { useColors } from "@/hooks/useColors";
import type { TrikeTerminal } from "@/hooks/useTrikeTerminal";
import { Button } from "@/components/ui/Button";
import { BottomSheet } from "@/components/ui/BottomSheet";
import {
  WALK_UP_PASSENGER_COUNTS,
  driversInLine,
  formatElapsed,
  terminalLine,
  terminalStrip,
} from "@/lib/trike-home";
import { font, radius, space, typography } from "@/constants/theme";

/** The small card above the main button; a tap opens the details. At a terminal the driver joins from here. */
export function terminalStrips(terminal: TrikeTerminal, offline: boolean, onPress: () => void): HomeStrip[] {
  const { card } = terminal;
  const strip = terminalStrip(card, offline);
  const action =
    card.kind === "nearest" && card.canJoin
      ? {
          title: "Join queue",
          onPress: () => void terminal.joinQueue(card.terminal.id),
          loading: terminal.joining,
          accessibilityHint: `Joins the queue at ${card.terminal.name}`,
        }
      : undefined;
  return strip ? [{ key: "terminal", ...strip, onPress, action }] : [];
}

/** Beside the online switch: icon over text, so "Online" keeps its room on a narrow phone. */
export function WalkUpButton({ terminal }: { terminal: TrikeTerminal }) {
  const colors = useColors();
  const disabled = !terminal.canStartWalkUp;
  return (
    <Pressable
      onPress={terminal.openPicker}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel="Walk-up trip"
      accessibilityHint="Records a trip for a passenger without the app"
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.walkUpButton,
        { backgroundColor: pressed ? colors.muted : colors.card, borderColor: colors.borderStrong },
        disabled && { opacity: 0.6 },
      ]}
    >
      <Feather name="plus" size={22} color={colors.accent} />
      <Text maxFontSizeMultiplier={1.2} style={[styles.walkUpText, { color: colors.foreground }]}>Walk-up</Text>
    </Pressable>
  );
}

/** In the details sheet: the open walk-up trip, or the nearest terminal with Join / Leave. */
export function TrikeTerminalDetails({ terminal, offline }: { terminal: TrikeTerminal; offline: boolean }) {
  const colors = useColors();
  const { card, walkUp } = terminal;
  if (walkUp) {
    return (
      <WalkUpInProgress
        trip={walkUp}
        busy={terminal.walkUpBusy}
        onFinish={terminal.openFare}
        onCancel={() => terminal.cancelWalkUp(walkUp)}
      />
    );
  }
  if (card.kind === "hidden") return null;
  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]} accessibilityRole="summary">
      <View style={styles.cardHeader}>
        <Feather name="map-pin" size={20} color={colors.accent} />
        <Text accessibilityRole="header" style={[styles.overline, { color: colors.mutedForeground }]}>Nearest terminal</Text>
      </View>
      {card.kind === "loading" ? (
        offline ? (
          <Text style={[styles.body, { color: colors.mutedForeground }]}>No signal. Terminals show when it's back.</Text>
        ) : (
          <ActivityIndicator color={colors.accent} accessibilityLabel="Loading terminals" style={{ marginVertical: 12 }} />
        )
      ) : card.kind === "no_terminal" ? (
        <Text style={[styles.body, { color: colors.mutedForeground }]}>No open terminals right now.</Text>
      ) : card.kind === "queued" ? (
        <>
          <Text style={[styles.title, { color: colors.foreground }]}>{card.terminalName}</Text>
          <Text
            style={[styles.place, { color: colors.primaryText }]}
            accessibilityLiveRegion="polite"
            accessibilityLabel={card.label.replace("·", ",")}
          >
            {card.label}
          </Text>
          <Button
            title="Leave"
            variant="outline"
            size="lg"
            onPress={terminal.leaveQueue}
            loading={terminal.leaving}
            accessibilityHint="Leaves the terminal queue. You will lose your place."
            style={styles.action}
          />
        </>
      ) : (
        <>
          <Text style={[styles.title, { color: colors.foreground }]}>{card.terminal.name}</Text>
          <Text style={[styles.body, { color: colors.mutedForeground }]}>
            {card.terminal.distanceM === null ? card.distanceLabel : `${card.distanceLabel} away`} · {driversInLine(card.terminal.waitingCount)}
          </Text>
          {card.hint ? (
            <Text style={[styles.body, { color: colors.warning }]} accessibilityLiveRegion="polite">
              {card.hint}
            </Text>
          ) : null}
          <Button
            title="Join queue"
            size="lg"
            onPress={() => terminal.joinQueue(card.terminal.id)}
            disabled={!card.canJoin}
            loading={terminal.joining}
            accessibilityHint={card.canJoin ? `Joins the queue at ${card.terminal.name}` : card.hint ?? undefined}
            style={styles.action}
          />
        </>
      )}
    </View>
  );
}

/** In the details sheet, under the nearest terminal: where else drivers wait. */
export function OtherTerminals({ terminal: { card } }: { terminal: TrikeTerminal }) {
  const colors = useColors();
  if (card.kind !== "nearest" || card.others.length === 0) return null;
  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Text accessibilityRole="header" style={[styles.overline, { color: colors.mutedForeground }]}>Other terminals</Text>
      {card.others.map((terminal) => (
        <View
          key={terminal.id}
          accessible
          accessibilityLabel={`${terminal.name}, ${terminalLine(terminal).replace(" ·", ",")}`}
          style={styles.otherTerminal}
        >
          <Text style={[styles.otherName, { color: colors.foreground }]}>{terminal.name}</Text>
          <Text style={[styles.body, { color: colors.mutedForeground }]}>{terminalLine(terminal)}</Text>
        </View>
      ))}
    </View>
  );
}

/** The passenger count picker and the fare entry. */
export function TrikeTerminalSheets({ terminal }: { terminal: TrikeTerminal }) {
  const colors = useColors();
  const { walkUp, sheets: s } = terminal;
  return (
    <>
      {/* Passenger count picker */}
      <BottomSheet
        visible={s.pickerOpen}
        onRequestClose={s.closePicker}
        animationType="fade"
        title="Walk-up trip"
        subtitle="How many passengers?"
      >
        <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel="Passengers">
          {WALK_UP_PASSENGER_COUNTS.map((n) => {
            const selected = n === s.passengers;
            return (
              <Pressable
                key={n}
                onPress={() => s.setPassengers(n)}
                accessibilityRole="radio"
                accessibilityLabel={`${n} passenger${n === 1 ? "" : "s"}`}
                accessibilityState={{ selected, checked: selected }}
                style={[
                  styles.chip,
                  {
                    backgroundColor: selected ? colors.accent : colors.background,
                    borderColor: selected ? colors.accent : colors.borderStrong,
                  },
                ]}
              >
                <Text style={[styles.chipText, { color: selected ? colors.accentForeground : colors.foreground }]}>{n}</Text>
              </Pressable>
            );
          })}
        </View>
        <Button title="Start walk-up trip" size="lg" onPress={s.startWalkUp} loading={s.starting} disabled={!terminal.canStartWalkUp} />
        <Button title="Close" variant="ghost" onPress={s.closePicker} disabled={s.starting} />
      </BottomSheet>

      {/* Finish with fare entry */}
      <BottomSheet
        visible={s.fareOpen && !!walkUp}
        onRequestClose={s.closeFare}
        animationType="fade"
        title="Finish walk-up trip"
      >
        <Text style={[styles.label, { color: colors.foreground }]} nativeID="fareLabel">
          Fare collected (₱)
        </Text>
        <TextInput
          value={s.fareText}
          onChangeText={s.setFareText}
          keyboardType="decimal-pad"
          placeholder="e.g. 30"
          placeholderTextColor={colors.mutedForeground}
          accessibilityLabel="Fare collected in pesos"
          accessibilityLabelledBy="fareLabel"
          maxLength={10}
          style={[
            styles.input,
            { color: colors.foreground, borderColor: s.fareError ? colors.destructiveText : colors.borderStrong, backgroundColor: colors.background },
          ]}
        />
        {s.fareError ? (
          <Text style={[styles.body, { color: colors.destructiveText }]} accessibilityLiveRegion="assertive">
            {s.fareError}
          </Text>
        ) : null}
        <Button
          title="Finish trip"
          size="lg"
          onPress={() => walkUp && s.finishWalkUp(walkUp)}
          loading={s.finishing}
          disabled={s.cancelling}
        />
        <Button
          title="Cancel walk-up"
          variant="destructiveOutline"
          onPress={() => walkUp && terminal.cancelWalkUp(walkUp)}
          loading={s.cancelling}
          disabled={s.finishing}
        />
        <Button title="Back" variant="ghost" onPress={s.closeFare} disabled={s.finishing || s.cancelling} />
      </BottomSheet>
    </>
  );
}

function WalkUpInProgress({
  trip,
  busy,
  onFinish,
  onCancel,
}: {
  trip: WalkUpTrip;
  busy: boolean;
  onFinish: () => void;
  onCancel: () => void;
}) {
  const colors = useColors();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const elapsed = formatElapsed(trip.startedAt, now);
  const pax = `${trip.passengerCount} passenger${trip.passengerCount === 1 ? "" : "s"}`;
  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.accent, borderWidth: 2 }]}>
      <View style={styles.cardHeader}>
        <Feather name="user-check" size={20} color={colors.accent} />
        <Text accessibilityRole="header" style={[styles.overline, { color: colors.mutedForeground }]}>Walk-up trip in progress</Text>
      </View>
      <Text
        style={[styles.elapsed, { color: colors.foreground }]}
        accessibilityLabel={`Elapsed time ${elapsed}`}
      >
        {elapsed}
      </Text>
      <Text style={[styles.body, { color: colors.mutedForeground }]}>{pax}</Text>
      <Button title="Finish" size="lg" onPress={onFinish} disabled={busy} accessibilityHint="Enter the fare and finish the trip" style={styles.action} />
      <Button title="Cancel walk-up" variant="destructiveOutline" onPress={onCancel} disabled={busy} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: radius.lg, padding: space.lg, gap: 6 },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: space.sm },
  overline: { ...typography.overline, flexShrink: 1 },
  title: { ...typography.h3, fontFamily: font.bold, fontSize: 18, marginTop: space.xs },
  body: { ...typography.bodySm, fontFamily: font.medium },
  label: { ...typography.label },
  place: { ...typography.value },
  elapsed: { ...typography.display, fontSize: 34, lineHeight: 40, fontVariant: ["tabular-nums"] },
  action: { marginTop: 10 },
  otherTerminal: { marginTop: space.sm, gap: 2 },
  otherName: { ...typography.bodyStrong },
  walkUpButton: {
    minWidth: 92,
    minHeight: 72,
    borderRadius: radius.xl,
    borderWidth: 1.5,
    paddingHorizontal: space.sm,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    elevation: 6,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
  },
  walkUpText: { ...typography.bodyStrong, textAlign: "center" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginVertical: 6 },
  chip: { minWidth: 56, minHeight: 56, borderRadius: radius.md, borderWidth: 1.5, alignItems: "center", justifyContent: "center", paddingHorizontal: space.md },
  chipText: { ...typography.value, fontSize: 20 },
  input: { borderWidth: 1.5, borderRadius: radius.md, minHeight: 56, paddingHorizontal: space.lg, fontSize: 22, fontFamily: font.semibold },
});
