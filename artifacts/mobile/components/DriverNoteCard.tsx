import React, { useState } from "react";
import { Modal, ScrollView, StyleSheet, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import type { Trip } from "@workspace/api-client-react";
import { DriverNoteField } from "@/components/DriverNoteField";
import { AppText, BottomSheet, Button, Card } from "@/components/ui";
import { spacing } from "@/constants/theme";
import { useModalInsets } from "@/hooks/useModalInsets";
import { driverNote, useDriverNote } from "@/lib/driver-note-store";
import type { TripStage } from "@/lib/trip-view";

/** The note for the driver on the page of a ride that waits for one, and the sheet to write or change it. */
export function DriverNoteCard({ trip, stage }: { trip: Trip; stage: TripStage }) {
  const sheetInsets = useModalInsets();
  const saved = useDriverNote();
  const note = saved?.tripId === trip.id ? saved : null;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");

  const waiting = stage === "searching" || stage === "offered";
  const edit = () => {
    setText(note?.text ?? "");
    setOpen(true);
  };
  const close = () => setOpen(false);
  const save = () => {
    driverNote.save(trip, text);
    setOpen(false);
  };

  if (saved === undefined) return null;
  return (
    <>
      {waiting && note && (
        <Card tone="outlined" style={styles.card}>
          <View accessibilityLiveRegion="polite" collapsable={false} style={styles.words}>
            <AppText>{`Your note: “${note.text}”`}</AppText>
            <AppText variant="bodySm" tone="muted">
              We send it when a driver accepts.
            </AppText>
          </View>
          <Button
            title="Change"
            variant="outline"
            size="sm"
            onPress={edit}
            accessibilityHint="Changes your note for the driver"
          />
        </Card>
      )}
      {waiting && !note && <Button title="Add a note for the driver" variant="ghost" onPress={edit} />}
      <Modal
        // A driver can accept while it is written: Save then sends it at once.
        visible={open && (waiting || stage === "accepted" || stage === "arrived")}
        transparent
        animationType="slide"
        onRequestClose={close}
      >
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" keyboardVerticalOffset={-sheetInsets.bottom}>
          <BottomSheet onBackdropPress={close} footer={<Button title="Save" onPress={save} />}>
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: spacing.sm }}>
              <DriverNoteField value={text} onChangeText={setText} opensKeyboard />
            </ScrollView>
          </BottomSheet>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  // With large text the button goes under the words.
  card: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: spacing.sm },
  words: { flexGrow: 1, flexShrink: 1, flexBasis: 180, gap: spacing.xxs },
});
