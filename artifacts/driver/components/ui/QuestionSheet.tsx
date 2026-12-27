import React from "react";
import { StyleSheet, Text } from "react-native";
import { typography } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { BottomSheet } from "./BottomSheet";
import { Button } from "./Button";

interface QuestionSheetProps {
  visible: boolean;
  /** "End duty?" */
  title: string;
  /** What the driver would lose. */
  body: string;
  /** The big button that changes nothing: "Keep driving". */
  keepTitle: string;
  endTitle: string;
  /** Also Android's Back button and a tap beside the sheet. */
  onKeep: () => void;
  onEnd: () => void;
}

/** Asked before one tap ends something. The safe answer is the big button. */
export function QuestionSheet({ visible, title, body, keepTitle, endTitle, onKeep, onEnd }: QuestionSheetProps) {
  const colors = useColors();
  return (
    <BottomSheet visible={visible} onRequestClose={onKeep} onScrimPress={onKeep} animationType="fade" title={title}>
      <Text style={[styles.body, { color: colors.foreground }]}>{body}</Text>
      <Button title={keepTitle} size="lg" wrap onPress={onKeep} />
      <Button title={endTitle} variant="destructiveOutline" size="lg" wrap onPress={onEnd} />
    </BottomSheet>
  );
}

const styles = StyleSheet.create({ body: { ...typography.body } });
