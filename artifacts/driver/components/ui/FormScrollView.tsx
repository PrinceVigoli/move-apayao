import React from "react";
import { Platform, ScrollView, type ScrollViewProps } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";

/** Kept free under the field that is typed in: its edge, a gap, and a large button. */
const ROOM_BELOW_FIELD = 96;

/**
 * The scrolling page of a form. Android draws the app behind the keyboard
 * (edge to edge), so the page itself makes room: the field that is typed in
 * and what is right below it stay in view, and the rest can be scrolled to.
 */
export function FormScrollView(props: ScrollViewProps) {
  if (Platform.OS === "web") return <ScrollView keyboardShouldPersistTaps="handled" {...props} />;
  return <KeyboardAwareScrollView bottomOffset={ROOM_BELOW_FIELD} keyboardShouldPersistTaps="handled" {...props} />;
}
